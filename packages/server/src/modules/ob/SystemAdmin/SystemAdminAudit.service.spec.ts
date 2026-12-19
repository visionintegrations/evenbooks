import { Logger } from '@nestjs/common';
import knexFactory from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { ObSystemAudit } from './models/ObSystemAudit.model';
import {
  MAX_REFUSALS_PER_HOUR,
  MAX_REFUSALS_PER_USER_AND_REASON,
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

/** The listed admin; every other user is an ordinary account. */
const ADMINS = new Set([12]);

const actor = (userId = 12, ip = '203.0.113.7') => ({
  userId,
  email: 'admin@example.com',
  ip,
});

/** Answers the counts from the rows written so far, like the database. */
function countingHarness() {
  const rows: any[][] = [];
  const h = harness((s) => {
    if (/^insert/i.test(s.sql)) {
      rows.push(s.bindings);
      return undefined;
    }
    const oneUser = /`user_id` = \?/i.test(s.sql);
    const [, , userId, reason] = s.bindings;
    return [
      {
        count: rows.filter((row) =>
          oneUser
            ? row.includes(userId) && row.includes(reason)
            : !row.includes(12),
        ).length,
      },
    ];
  });
  const written = (userId: number) =>
    rows.filter((row) => row.includes(userId)).length;
  return { ...h, written };
}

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

  it('records a refusal once per user, reason, address and hour', async () => {
    const h = harness();
    await h.service.recordRefusal(actor(), 'ip', ADMINS);
    await Promise.all([
      h.service.recordRefusal(actor(), 'ip', ADMINS),
      h.service.recordRefusal(actor(), 'ip', ADMINS),
    ]);
    expect(h.inserts()).toHaveLength(1);
    expect(h.inserts()[0].sql).toMatch(
      /^insert ignore into `ob_system_audit`/i,
    );

    await h.service.recordRefusal(actor(), 'host', ADMINS);
    await h.service.recordRefusal(actor(13), 'ip', ADMINS);
    await h.service.recordRefusal(actor(12, '203.0.113.8'), 'ip', ADMINS);
    expect(h.inserts()).toHaveLength(4);

    jest.setSystemTime(new Date('2026-12-18T11:00:00Z'));
    await h.service.recordRefusal(actor(), 'ip', ADMINS);
    expect(h.inserts()).toHaveLength(5);
    const keys = h
      .inserts()
      .flatMap((s) => s.bindings)
      .filter((binding) => /^\d+:\w+:\w+:\d+$/.test(String(binding)));
    expect(new Set(keys).size).toBe(5);
  });

  it('stops at the hourly limit, warns once, and starts again next hour', async () => {
    let written = MAX_REFUSALS_PER_HOUR - 1;
    const h = harness((s) =>
      /not in/i.test(s.sql) ? [{ count: written }] : undefined,
    );
    await h.service.recordRefusal(actor(1), 'ip', ADMINS);
    expect(h.inserts()).toHaveLength(1);

    written = MAX_REFUSALS_PER_HOUR;
    await h.service.recordRefusal(actor(2), 'ip', ADMINS);
    expect(h.inserts()).toHaveLength(1);
    // Once the limit is known, refusals cost no queries.
    const queries = h.log.length;
    await h.service.recordRefusal(actor(3), 'ip', ADMINS);
    expect(h.log).toHaveLength(queries);
    expect(warn).toHaveBeenCalledTimes(1);

    // Uses are still recorded.
    await h.service.recordUse(actor(), 'status.view');
    expect(h.inserts()).toHaveLength(2);

    written = 0;
    jest.setSystemTime(new Date('2026-12-18T11:00:00Z'));
    await h.service.recordRefusal(actor(2), 'ip', ADMINS);
    expect(h.inserts()).toHaveLength(3);
  });

  it('counts the refusals of this clock hour only', async () => {
    const h = harness();
    await h.service.recordRefusal(actor(), 'ip', ADMINS);
    expect(h.log[0].bindings).toEqual([
      'refused',
      new Date('2026-12-18T10:00:00Z'),
      12,
      'ip',
    ]);
  });

  it('still records a listed admin when ordinary accounts reach the limit', async () => {
    const h = countingHarness();
    for (let i = 0; i < MAX_REFUSALS_PER_HOUR + 5; i++) {
      await h.service.recordRefusal(actor(100 + i), 'not_listed', ADMINS);
    }
    expect(h.inserts()).toHaveLength(MAX_REFUSALS_PER_HOUR);

    await h.service.recordRefusal(actor(), 'ip', ADMINS);
    expect(h.written(12)).toBe(1);
  });

  it('leaves the room of ordinary accounts alone when an admin is refused', async () => {
    const h = countingHarness();
    await h.service.recordRefusal(actor(), 'ip', ADMINS);
    await h.service.recordRefusal(actor(13), 'ip', ADMINS);
    const total = h.log.find((s) => /not in/i.test(s.sql));
    expect(total?.bindings).toEqual([
      'refused',
      new Date('2026-12-18T10:00:00Z'),
      12,
    ]);
  });

  it.each([12, 13])(
    'bounds one user with many addresses, per reason (user %i)',
    async (userId) => {
      const h = countingHarness();
      const flood = () =>
        Promise.all(
          Array.from({ length: 500 }, (_, i) =>
            h.service.recordRefusal(
              actor(userId, `2001:db8::${i.toString(16)}`),
              'ip',
              ADMINS,
            ),
          ),
        );
      await flood();
      expect(h.written(userId)).toBe(MAX_REFUSALS_PER_USER_AND_REASON);
      expect((h.service as any).seen.size).toBeLessThanOrEqual(
        MAX_REFUSALS_PER_USER_AND_REASON,
      );
      // Once the limit is known, refusals cost no queries.
      const queries = h.log.length;
      await flood();
      expect(h.log).toHaveLength(queries);
      expect(warn).toHaveBeenCalledTimes(userId === 12 ? 1 : 0);

      // Another reason, and another user, still get recorded.
      await h.service.recordRefusal(actor(userId), 'host', ADMINS);
      await h.service.recordRefusal(actor(14), 'ip', ADMINS);
      expect(h.written(userId)).toBe(MAX_REFUSALS_PER_USER_AND_REASON + 1);
      expect(h.written(14)).toBe(1);
    },
  );

  it('keeps to the limit per user after a restart', async () => {
    const h = harness((s) =>
      /`user_id` = \?/i.test(s.sql)
        ? [{ count: MAX_REFUSALS_PER_USER_AND_REASON }]
        : undefined,
    );
    await h.service.recordRefusal(actor(), 'ip', ADMINS);
    expect(h.inserts()).toHaveLength(0);
  });

  it('fits any address in the throttle key column', async () => {
    const h = harness();
    const user = actor(4294967295, 'x'.repeat(500));
    await h.service.recordRefusal(user, 'email_mismatch', ADMINS);
    const key = h
      .inserts()[0]
      .bindings.find((binding) => /^4294967295:/.test(String(binding)));
    expect(key.length).toBeLessThanOrEqual(80);
  });

  it('keeps to the limit when many refusals arrive together', async () => {
    const h = countingHarness();
    await Promise.all(
      Array.from({ length: MAX_REFUSALS_PER_HOUR + 50 }, (_, i) =>
        h.service.recordRefusal(actor(i + 100), 'ip', ADMINS),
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
      h.service.recordRefusal(actor(), 'ip', ADMINS),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    broken = false;
    await h.service.recordRefusal(actor(), 'ip', ADMINS);
    expect(h.inserts()).toHaveLength(1);
  });
});
