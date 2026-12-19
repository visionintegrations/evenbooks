import { Logger } from '@nestjs/common';
import knexFactory from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { ObSystemAudit } from './models/ObSystemAudit.model';
import {
  MAX_REFUSALS_PER_HOUR,
  SystemAdminAuditService,
} from './SystemAdminAudit.service';

/** The real model and query builder; only the database driver is replaced. */
type Stmt = { sql: string; bindings: any[] };

function harness(answer: (s: Stmt) => any = () => undefined) {
  const log: Stmt[] = [];
  const knex = knexFactory({
    client: 'mysql2',
    ...knexSnakeCaseMappers({ upperCase: true }),
  });
  const client: any = knex.client;
  client.acquireConnection = async () => ({});
  client.releaseConnection = async () => undefined;
  client._query = async (_connection: any, obj: any) => {
    const stmt = { sql: obj.sql as string, bindings: obj.bindings as any[] };
    log.push(stmt);
    obj.response = [
      answer(stmt) ??
        (/^insert/i.test(stmt.sql)
          ? { insertId: 1, affectedRows: 1 }
          : [{ count: 0 }]),
      [],
    ];
    return obj;
  };
  class Audit extends ObSystemAudit {}
  Audit.knex(knex);
  return {
    log,
    service: new SystemAdminAuditService(Audit as any),
    inserts: () => log.filter((s) => /^insert/i.test(s.sql)),
  };
}

const actor = (userId = 12) => ({
  userId,
  email: 'admin@example.com',
  ip: '203.0.113.7',
});

describe('SystemAdminAuditService', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-12-18T10:15:00Z'),
      doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'],
    });
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('records every use, without a throttle key', async () => {
    const h = harness();
    await h.service.recordUse(actor(), 'status.view');
    await h.service.recordUse(actor(), 'status.view');
    expect(h.inserts()).toHaveLength(2);
    expect(h.inserts()[0].sql).not.toContain('throttle_key');
  });

  it('throws when a use cannot be recorded', async () => {
    const h = harness(() => {
      throw new Error('gone');
    });
    await expect(h.service.recordUse(actor(), 'status.view')).rejects.toThrow(
      'gone',
    );
  });

  it('records a refusal once per user, reason and hour', async () => {
    const h = harness();
    await h.service.recordRefusal(actor(), 'ip');
    await Promise.all([
      h.service.recordRefusal(actor(), 'ip'),
      h.service.recordRefusal(actor(), 'ip'),
    ]);
    expect(h.inserts()).toHaveLength(1);
    expect(h.inserts()[0].sql).toMatch(
      /^insert ignore into `ob_system_audit`/i,
    );

    await h.service.recordRefusal(actor(), 'host');
    await h.service.recordRefusal(actor(13), 'ip');
    expect(h.inserts()).toHaveLength(3);

    jest.setSystemTime(new Date('2026-12-18T11:00:00Z'));
    await h.service.recordRefusal(actor(), 'ip');
    expect(h.inserts()).toHaveLength(4);
    const keys = h
      .inserts()
      .flatMap((s) => s.bindings)
      .filter((binding) => /^\d+:\w+:\d+$/.test(String(binding)));
    expect(new Set(keys).size).toBe(4);
  });

  it('stops at the hourly limit, warns once, and starts again next hour', async () => {
    let written = MAX_REFUSALS_PER_HOUR - 1;
    const h = harness((s) =>
      /^select/i.test(s.sql) ? [{ count: written }] : undefined,
    );
    await h.service.recordRefusal(actor(1), 'ip');
    expect(h.inserts()).toHaveLength(1);

    written = MAX_REFUSALS_PER_HOUR;
    await h.service.recordRefusal(actor(2), 'ip');
    expect(h.inserts()).toHaveLength(1);
    // Once the limit is known, refusals cost no queries.
    const queries = h.log.length;
    await h.service.recordRefusal(actor(3), 'ip');
    expect(h.log).toHaveLength(queries);
    expect(warn).toHaveBeenCalledTimes(1);

    // Uses are still recorded.
    await h.service.recordUse(actor(), 'status.view');
    expect(h.inserts()).toHaveLength(2);

    written = 0;
    jest.setSystemTime(new Date('2026-12-18T11:00:00Z'));
    await h.service.recordRefusal(actor(2), 'ip');
    expect(h.inserts()).toHaveLength(3);
  });

  it('counts the refusals of this clock hour only', async () => {
    const h = harness();
    await h.service.recordRefusal(actor(), 'ip');
    expect(h.log[0].bindings).toEqual([
      'refused',
      new Date('2026-12-18T10:00:00Z'),
    ]);
  });

  it('keeps to the limit when many refusals arrive together', async () => {
    let written = 0;
    const h = harness((s) => {
      if (/^select/i.test(s.sql)) return [{ count: written }];
      written += 1;
      return undefined;
    });
    await Promise.all(
      Array.from({ length: MAX_REFUSALS_PER_HOUR + 50 }, (_, i) =>
        h.service.recordRefusal(actor(i + 1), 'ip'),
      ),
    );
    expect(h.inserts()).toHaveLength(MAX_REFUSALS_PER_HOUR);
  });

  it('does not throw when a refusal cannot be written, and tries again', async () => {
    let broken = true;
    const h = harness(() => {
      if (broken) throw new Error('gone');
    });
    await expect(
      h.service.recordRefusal(actor(), 'ip'),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    broken = false;
    await h.service.recordRefusal(actor(), 'ip');
    expect(h.inserts()).toHaveLength(1);
  });
});
