import { HttpStatus, Logger } from '@nestjs/common';
import { KnexTimeoutError } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PaymentSettlementService } from './PaymentSettlement.service';

/**
 * M7a review fixes: an unknown checkout reference must make the provider retry (non-2xx), the webhook
 * must never act without an organization user, and an engine refusal to post (closed period, etc.)
 * must leave a flagged event and a needs-review intent instead of a 500 the provider retries forever.
 */

type Call = { m: string; args: unknown[] };

/** A thenable query stub: every builder call is recorded and returns itself; awaiting resolves `result`. */
const chain = (
  result: unknown,
  calls: Call[],
  fail?: Record<string, Error>,
) => {
  const b: any = {};
  for (const m of [
    'findOne',
    'findById',
    'forUpdate',
    'where',
    'modify',
    'orderBy',
    'insert',
    'patch',
  ])
    b[m] = jest.fn((...args: unknown[]) => {
      calls.push({ m, args });
      if (fail?.[m]) {
        const err = fail[m];
        return {
          then: (_ok: any, ko: any) => Promise.reject(err).then(_ok, ko),
        };
      }
      return b;
    });
  b.first = jest.fn(() => Promise.resolve(result));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const event = {
  eventId: 'evt_1',
  type: 'payment.succeeded',
  providerRef: 'ref_1',
  amountMinor: 10000,
  currency: 'USD',
  paidAt: '2026-01-10T10:00:00Z',
  method: 'card',
  feeMinor: null,
};

const intent = {
  id: 7,
  invoiceId: 3,
  customerId: 4,
  provider: 'test',
  publicRef: 'pubref_abcdefghijklmnop',
  amount: 100,
  currencyCode: 'USD',
  status: 'pending',
  paymentReceivedId: null,
  method: 'card',
};

const build = (opts: {
  route?: unknown;
  owner?: unknown;
  createPayment?: () => Promise<unknown>;
}) => {
  const eventCalls: Call[] = [];
  const intentCalls: Call[] = [];
  const trxs: number[] = [];
  const cls = { set: jest.fn() };
  const uow = {
    withTransaction: jest.fn(async (work: (t: unknown) => unknown) => {
      trxs.push(trxs.length + 1);
      return work({ trx: trxs.length });
    }),
  };
  const createPaymentReceived = {
    createPaymentReceived: jest.fn(
      opts.createPayment ?? (() => Promise.resolve({ id: 99 })),
    ),
  };
  const s = new PaymentSettlementService(
    {
      enabled: () => ({ id: 'test', verifyWebhook: () => event }),
    } as any,
    { depositAccountId: () => Promise.resolve(5) } as any,
    uow as any,
    cls as any,
    {
      getTenantMetadata: () =>
        Promise.resolve({ timezone: 'UTC', baseCurrency: 'USD' }),
    } as any,
    createPaymentReceived as any,
    { getClosingDate: () => Promise.resolve({ closingDate: null }) } as any,
    { isVoided: () => Promise.resolve(false) } as any,
    { record: jest.fn(() => Promise.resolve()) } as any,
    (() => ({ query: () => chain(intent, intentCalls) })) as any,
    (() => ({ query: () => chain(1, eventCalls) })) as any,
    (() => ({
      query: () => chain({ id: 3, dueAmount: 100, branchId: null }, []),
    })) as any,
    {
      query: () =>
        chain(
          'route' in opts
            ? opts.route
            : { tenantId: 1, intentId: intent.id, provider: 'test' },
          [],
        ),
    } as any,
    { query: () => chain({ id: 1, organizationId: 'org-1' }, []) } as any,
    {
      query: () => chain('owner' in opts ? opts.owner : { id: 11 }, []),
    } as any,
  );
  return { s, cls, uow, eventCalls, intentCalls, createPaymentReceived };
};

const webhook = (s: PaymentSettlementService) =>
  s.handleWebhook('test', Buffer.from('{}'), {});

describe('PaymentSettlementService review fixes', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('an unknown checkout reference answers non-2xx (409) so the provider retries, logged at error', async () => {
    const { s } = build({ route: undefined });
    const err = await webhook(s).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(err.errorType).toBe('WEBHOOK_UNKNOWN_REF');
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it('refuses to act when the organization has no active user', async () => {
    const { s, uow } = build({ owner: undefined });
    await expect(webhook(s)).rejects.toThrow(/no active user/i);
    expect(uow.withTransaction).not.toHaveBeenCalled();
  });

  it('switches CLS to the tenant and its owner', async () => {
    const { s, cls } = build({});
    await webhook(s);
    expect(cls.set).toHaveBeenCalledWith('organizationId', 'org-1');
    expect(cls.set).toHaveBeenCalledWith('userId', 11);
  });

  it('an engine refusal to post records a flagged event and a needs-review intent, and answers 2xx', async () => {
    const refused = new ServiceError(
      'TRANSACTIONS_DATE_LOCKED',
      'Transactions locked',
    );
    const { s, uow, eventCalls, intentCalls } = build({
      createPayment: () => Promise.reject(refused),
    });
    const out = await webhook(s);
    expect(out).toEqual({ received: true, result: 'flagged' });
    // The posting transaction rolled back; a second, small transaction records the outcome.
    expect(uow.withTransaction).toHaveBeenCalledTimes(2);
    const inserts = eventCalls.filter((c) => c.m === 'insert');
    expect(inserts).toHaveLength(2);
    expect(inserts[1].args[0]).toMatchObject({
      providerEventId: 'evt_1',
      intentId: intent.id,
      result: 'flagged',
    });
    expect((inserts[1].args[0] as any).error).toContain(
      'TRANSACTIONS_DATE_LOCKED',
    );
    const patches = intentCalls.filter((c) => c.m === 'patch');
    expect(patches[patches.length - 1].args[0]).toMatchObject({
      needsReview: true,
      reviewReason: 'posting_failed',
    });
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it.each([
    [
      'a deadlock',
      () => Object.assign(new Error('Deadlock'), { code: 'ER_LOCK_DEADLOCK' }),
    ],
    ['a lost connection', () => new Error('connection lost')],
    ['a Knex timeout', () => new KnexTimeoutError('operation timed out')],
  ])(
    '%s while posting rethrows (5xx, provider retries) without flagging',
    async (_label, makeError) => {
      const failure = makeError();
      const { s, uow, eventCalls, intentCalls } = build({
        createPayment: () => Promise.reject(failure),
      });
      await expect(webhook(s)).rejects.toBe(failure);
      expect(uow.withTransaction).toHaveBeenCalledTimes(1);
      expect(
        eventCalls.filter(
          (c) => c.m === 'insert' && (c.args[0] as any)?.result === 'flagged',
        ),
      ).toHaveLength(0);
      expect(
        intentCalls.filter(
          (c) => c.m === 'patch' && (c.args[0] as any)?.needsReview,
        ),
      ).toHaveLength(0);
    },
  );

  it('a non-engine failure (database down) still answers 500 so the provider retries', async () => {
    const { s } = build({});
    (s as any).settings.depositAccountId = () =>
      Promise.reject(new Error('connection lost'));
    await expect(webhook(s)).rejects.toThrow('connection lost');
  });
});
