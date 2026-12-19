import knexFactory from 'knex';
import { TenantModel } from '@/modules/System/models/TenantModel';
import {
  errorCode,
  HeldWebhooksService,
  retryDelay,
  WebhookToHold,
} from './HeldWebhooks.service';
import { ObHeldWebhook } from './models/ObHeldWebhook.model';
import { ObTenantSuspension } from './models/ObTenantSuspension.model';
import { TenantSuspensionService } from './TenantSuspension.service';

const EVENT: WebhookToHold = {
  tenantId: 1,
  source: 'payments:test',
  eventId: 'evt_1',
  orderKey: 'intent:7',
  occurredAt: new Date('2026-01-01T00:00:00Z'),
  payload: { intentId: 7 },
};

describe('HeldWebhooksService.hold', () => {
  let suspended: boolean;
  let waiting: boolean;
  let failWith: { on: RegExp; error: Error & { code?: string } } | null;
  let log: { sql: string; bindings: readonly unknown[] }[];
  const emit = jest.fn();

  const knex = knexFactory({ client: 'mysql2' });
  const answer = (sql: string) => {
    if (failWith?.on.test(sql)) throw failWith.error;
    if (/from `tenants`/.test(sql)) return [{ id: 1 }];
    if (/from `ob_tenant_suspensions`/.test(sql)) {
      return suspended ? [{ tenantId: 1 }] : [];
    }
    if (/^select.*from `ob_held_webhooks`/.test(sql)) {
      return waiting ? [{ id: 3 }] : [];
    }
    return { insertId: 1, affectedRows: 1 };
  };
  const build = () => {
    const tenantModel = TenantModel.bindKnex(knex) as any;
    const service = new HeldWebhooksService(
      knex,
      ObHeldWebhook.bindKnex(knex) as any,
      tenantModel,
      new TenantSuspensionService(
        ObTenantSuspension.bindKnex(knex) as any,
        tenantModel,
      ),
      { emit } as any,
    );
    const error = jest.fn();
    (service as any).logger = { error };
    return { service, error };
  };
  const inserts = () => log.filter(({ sql }) => /^insert/.test(sql));

  beforeAll(() => {
    // On the prototype, because a transaction makes its own client from it.
    const proto = Object.getPrototypeOf(knex.client);
    jest.spyOn(proto, 'acquireConnection').mockResolvedValue({});
    jest.spyOn(proto, 'releaseConnection').mockResolvedValue(undefined);
    jest
      .spyOn(proto, '_query')
      .mockImplementation(async (_connection: any, obj: any) => {
        log.push({ sql: obj.sql, bindings: obj.bindings });
        obj.response = [answer(obj.sql), []];
        return obj;
      });
  });
  afterAll(() => jest.restoreAllMocks());

  beforeEach(() => {
    suspended = false;
    waiting = false;
    failWith = null;
    log = [];
    emit.mockReset();
  });

  it('lets the event of a company that is not suspended through', async () => {
    expect(await build().service.hold(EVENT)).toBe(false);
    expect(inserts()).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });

  it('locks the company before it reads anything, and stores the event', async () => {
    suspended = true;
    expect(await build().service.hold(EVENT)).toBe(true);
    expect(log[0].sql).toMatch(/^BEGIN/i);
    expect(log[1].sql).toMatch(/from `tenants`.* lock in share mode$/);
    expect(inserts()).toHaveLength(1);
    expect(inserts()[0].bindings).toEqual(
      expect.arrayContaining([
        'evt_1',
        'intent:7',
        '{"intentId":7}',
        'waiting',
      ]),
    );
    // Nothing to apply before the reactivation.
    expect(emit).not.toHaveBeenCalled();
  });

  it('queues an event behind older ones of its payment', async () => {
    waiting = true;
    expect(await build().service.hold(EVENT)).toBe(true);
    expect(inserts()).toHaveLength(1);
    expect(emit).toHaveBeenCalledWith('ob.held-webhooks.ready', {
      tenantId: 1,
    });
  });

  it('holds an event without an order during a suspension only', async () => {
    waiting = true;
    const event = { ...EVENT, unordered: true };
    expect(await build().service.hold(event)).toBe(false);
    suspended = true;
    expect(await build().service.hold(event)).toBe(true);
    expect(inserts()).toHaveLength(1);
  });

  it('takes an event that is stored already as held', async () => {
    suspended = true;
    const error = Object.assign(new Error('x'), { code: 'ER_DUP_ENTRY' });
    failWith = { on: /^insert/, error };
    expect(await build().service.hold(EVENT)).toBe(true);
  });

  it.each([
    ['locked', /from `tenants`/],
    ['checked', /from `ob_tenant_suspensions`/],
    ['stored', /^insert/],
  ])(
    'asks for the event again when it cannot be %s, and logs no values',
    async (_step, on) => {
      suspended = true;
      const error = Object.assign(new Error('insert ... secret'), {
        code: 'ER_LOCK_WAIT_TIMEOUT',
      });
      failWith = { on, error };
      const { service, error: logged } = build();
      await expect(service.hold(EVENT)).rejects.toMatchObject({
        status: 503,
        response: { errors: [{ type: 'WEBHOOK_NOT_STORED' }] },
      });
      expect(logged.mock.calls[0][0]).toContain('ER_LOCK_WAIT_TIMEOUT');
      expect(logged.mock.calls[0][0]).not.toContain('secret');
    },
  );
});

it('waits longer after each failure, at most 6 hours', () => {
  expect([1, 2, 3, 50].map((n) => retryDelay(n) / 60000)).toEqual([
    1, 2, 4, 360,
  ]);
});

it('names an error without its message', () => {
  expect(errorCode(new TypeError('secret'))).toBe('TypeError');
  expect(errorCode({ errorType: 'NOT_FOUND', name: 'Error' })).toBe(
    'NOT_FOUND',
  );
  expect(errorCode({ code: 'a message with secret' })).toBe('Error');
  expect(errorCode(null)).toBe('Error');
});
