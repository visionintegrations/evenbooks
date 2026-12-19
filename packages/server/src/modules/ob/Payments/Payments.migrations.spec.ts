/**
 * M7a migrations are idempotent: a re-run where they already (partly) ran is a no-op, and down()
 * only drops what exists. A system DB left with the routes table must not make --migrate loop.
 */
import knexFactory from 'knex';
import { knexSnakeCaseMappers } from 'objection';
const systemMigration = require('@/database/system/migrations/20261219120000_ob_payments_system.js');
import * as tenantMigration from '@/database/tenant/migrations/20261219120000_ob_payments';
import * as m7dMigration from '@/database/tenant/migrations/20261223120000_ob_payment_refunds_fees';
import * as rerunMigration from '@/database/tenant/migrations/20261231120300_ob_flag_voided_online_payments_rerun';
import { PAYMENT_VOIDED_REVIEW_REASON } from './VoidedOnlinePayment.subscriber';

const fakeKnex = (tables: string[], indexes: string[]) => {
  const schema = {
    hasTable: jest.fn((t: string) => Promise.resolve(tables.includes(t))),
    createTable: jest.fn(() => Promise.resolve()),
    alterTable: jest.fn(() => Promise.resolve()),
    dropTableIfExists: jest.fn(() => Promise.resolve()),
  };
  const knex: any = jest.fn(() => {
    let name = '';
    const b: any = {
      whereRaw: () => b,
      andWhere: (w: { index_name: string }) => {
        name = w.index_name;
        return b;
      },
      first: () =>
        Promise.resolve(
          indexes.includes(name) ? { index_name: name } : undefined,
        ),
    };
    return b;
  });
  knex.raw = jest.fn((_sql: string, [t]: string[]) =>
    tables.includes(t)
      ? Promise.resolve([[{ 1: 1 }]])
      : Promise.reject(
          Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }),
        ),
  );
  knex.schema = schema;
  return { knex, schema };
};

describe('Evenbooks M7a migrations are idempotent', () => {
  it('system up() creates the routes table and link index on a fresh DB', async () => {
    const { knex, schema } = fakeKnex(['payment_links'], []);
    await systemMigration.up(knex);
    expect(schema.createTable).toHaveBeenCalledWith(
      'ob_payment_routes',
      expect.any(Function),
    );
    expect(schema.alterTable).toHaveBeenCalledWith(
      'payment_links',
      expect.any(Function),
    );
  });

  it('system up() is a no-op when it already ran', async () => {
    const { knex, schema } = fakeKnex(
      ['payment_links', 'ob_payment_routes'],
      ['payment_links_link_id_unique'],
    );
    await systemMigration.up(knex);
    expect(schema.createTable).not.toHaveBeenCalled();
    expect(schema.alterTable).not.toHaveBeenCalled();
  });

  it('system down() skips the missing index and still drops the table', async () => {
    const { knex, schema } = fakeKnex(['payment_links'], []);
    await systemMigration.down(knex);
    expect(schema.alterTable).not.toHaveBeenCalled();
    expect(schema.dropTableIfExists).toHaveBeenCalledWith('ob_payment_routes');
  });

  it('system down() drops the index when present', async () => {
    const { knex, schema } = fakeKnex(
      ['payment_links', 'ob_payment_routes'],
      ['payment_links_link_id_unique'],
    );
    await systemMigration.down(knex);
    expect(schema.alterTable).toHaveBeenCalledWith(
      'payment_links',
      expect.any(Function),
    );
  });

  it('tenant up() creates only the missing tables', async () => {
    const { knex, schema } = fakeKnex(['ob_payment_intents'], []);
    await tenantMigration.up(knex);
    const created = schema.createTable.mock.calls.map((c: unknown[]) => c[0]);
    expect(created).toEqual([
      'ob_payment_events',
      'ob_invoice_payment_options',
    ]);
  });

  it('tenant down() drops all three tables, guarded', async () => {
    const { knex, schema } = fakeKnex([], []);
    await tenantMigration.down(knex);
    expect(schema.dropTableIfExists).toHaveBeenCalledTimes(3);
  });
});

/** M7d: refunds and fees migration (idempotent, backfills M7c refunds). */
const m7dKnex = (opts: {
  tables: string[];
  columns: string[];
  refunded?: Record<string, unknown>[];
}) => {
  const ops: { table: string; op: string; arg?: unknown }[] = [];
  const schema = {
    hasTable: jest.fn((t: string) => Promise.resolve(opts.tables.includes(t))),
    hasColumn: jest.fn((_t: string, c: string) =>
      Promise.resolve(opts.columns.includes(c)),
    ),
    createTable: jest.fn(() => Promise.resolve()),
    alterTable: jest.fn(() => Promise.resolve()),
    dropTableIfExists: jest.fn(() => Promise.resolve()),
  };
  const knex: any = jest.fn((table: string) => {
    const b: any = {
      where: () => b,
      update: (arg: unknown) => {
        ops.push({ table, op: 'update', arg });
        return Promise.resolve(1);
      },
      select: () => Promise.resolve(opts.refunded ?? []),
      insert: (arg: unknown) => {
        ops.push({ table, op: 'insert', arg });
        return Promise.resolve([1]);
      },
    };
    return b;
  });
  knex.schema = schema;
  knex.raw = (sql: string) => ({ sql });
  knex.fn = { now: () => 'now()' };
  return { knex, schema, ops };
};

describe('Evenbooks M7d migration 20261223120000_ob_payment_refunds_fees', () => {
  it('adds the intent columns, backfills refunded intents, and creates both tables', async () => {
    const { knex, schema, ops } = m7dKnex({
      tables: [],
      columns: [],
      refunded: [
        {
          id: 4,
          payment_received_id: 40,
          provider: 'test',
          provider_refund_id: 'tr_1',
          received_amount: '200.000',
          currency_code: 'USD',
          refunded_at: '2026-12-01 10:00:00',
        },
      ],
    });
    await m7dMigration.up(knex);
    expect(schema.alterTable).toHaveBeenCalledWith(
      'ob_payment_intents',
      expect.any(Function),
    );
    expect(ops[0]).toMatchObject({ table: 'ob_payment_intents', op: 'update' });
    const created = schema.createTable.mock.calls.map((c: unknown[]) => c[0]);
    expect(created).toEqual(['ob_payment_refunds', 'ob_payment_fees']);
    const backfill = ops.find((o) => o.op === 'insert');
    expect(backfill?.table).toBe('ob_payment_refunds');
    expect((backfill?.arg as any[])[0]).toMatchObject({
      intent_id: 4,
      provider_refund_id: 'tr_1',
      amount: '200.000',
      status: 'succeeded',
      kind: 'void',
    });
  });

  it('is a no-op when it already ran', async () => {
    const { knex, schema, ops } = m7dKnex({
      tables: ['ob_payment_refunds', 'ob_payment_fees'],
      columns: ['refunded_amount', 'fee_status'],
    });
    await m7dMigration.up(knex);
    expect(schema.alterTable).not.toHaveBeenCalled();
    expect(schema.createTable).not.toHaveBeenCalled();
    expect(ops).toEqual([]);
  });

  it('down() drops both tables and only the columns that exist', async () => {
    const { knex, schema } = m7dKnex({ tables: [], columns: ['fee_status'] });
    await m7dMigration.down(knex);
    expect(schema.dropTableIfExists).toHaveBeenCalledWith('ob_payment_fees');
    expect(schema.dropTableIfExists).toHaveBeenCalledWith('ob_payment_refunds');
    expect(schema.alterTable).toHaveBeenCalledTimes(1);
  });
});

describe('voided online payments backfill', () => {
  const backfill = require('@/database/tenant/migrations/20261231120000_ob_flag_voided_online_payments');

  const recorder = (tables: string[]) => {
    const calls: { m: string; args: unknown[] }[] = [];
    const builder = (): any => {
      const b: any = {};
      for (const m of [
        'where',
        'whereNull',
        'orWhere',
        'whereNotNull',
        'whereRaw',
        'select',
        'from',
      ])
        b[m] = (...args: unknown[]) => {
          calls.push({ m, args });
          if (typeof args[0] === 'function') args[0](builder());
          return b;
        };
      b.whereExists = (fn: (q: any) => void) => {
        calls.push({ m: 'whereExists', args: [] });
        fn(builder());
        return b;
      };
      b.update = (patch: unknown) => {
        calls.push({ m: 'update', args: [patch] });
        return Promise.resolve(1);
      };
      return b;
    };
    const knex: any = jest.fn(() => builder());
    knex.schema = {
      hasTable: jest.fn((t: string) => Promise.resolve(tables.includes(t))),
    };
    knex.raw = (s: string) => s;
    knex.fn = { now: () => 'NOW()' };
    return { knex, calls };
  };

  it('flags succeeded intents of voided payments that have no review note', async () => {
    const { knex, calls } = recorder([
      'ob_payment_intents',
      'ob_document_voids',
    ]);
    await backfill.up(knex);
    expect(knex).toHaveBeenCalledWith('ob_payment_intents');
    expect(calls).toContainEqual({ m: 'where', args: ['status', 'succeeded'] });
    expect(calls).toContainEqual({ m: 'whereNull', args: ['review_reason'] });
    expect(calls).toContainEqual({ m: 'orWhere', args: ['review_reason', ''] });
    expect(calls).toContainEqual({ m: 'from', args: ['ob_document_voids'] });
    expect(calls).toContainEqual({
      m: 'where',
      args: ['ob_document_voids.document_type', 'PaymentReceive'],
    });
    expect(calls.find((c) => c.m === 'update')?.args[0]).toEqual({
      needs_review: true,
      review_reason: 'payment voided; refund at provider not issued',
      updated_at: 'NOW()',
    });
  });

  it('skips a tenant without the payments or voids tables, and down() changes nothing', async () => {
    const { knex, calls } = recorder(['ob_payment_intents']);
    await backfill.up(knex);
    expect(calls).toHaveLength(0);
    await expect(backfill.down(knex)).resolves.toBeUndefined();
    expect(knex).not.toHaveBeenCalled();
  });
});

/**
 * 20261231120300 reruns the backfill above, whose hasTable() guard is always false on
 * case-sensitive MySQL. SQL is built by a real knex with the engine's identifier mapper and only
 * its execution is faked. The row-level behaviour is in test/ob-payments-refund.e2e-spec.ts.
 */
describe('voided online payments backfill, rerun with a working table check', () => {
  const build = (missing: string[] = [], failWith?: string) => {
    const statements: { sql: string; bindings: unknown[] }[] = [];
    const knex = knexFactory({
      client: 'mysql2',
      ...knexSnakeCaseMappers({ upperCase: true }),
    });
    const client: any = knex.client;
    client.acquireConnection = async () => ({});
    client.releaseConnection = async () => undefined;
    client._query = async (_connection: unknown, obj: any) => {
      // hasTable() as it behaves on case-sensitive MySQL: never finds the upper-case table.
      if (/information_schema/i.test(obj.sql)) {
        obj.response = [[], []];
        return obj;
      }
      const table = /^SELECT 1 FROM `(\w+)` LIMIT 0$/.exec(obj.sql)?.[1];
      if (table && failWith) {
        throw Object.assign(new Error(failWith), { code: failWith });
      }
      if (table && missing.includes(table)) {
        throw Object.assign(new Error(`no table ${table}`), {
          code: 'ER_NO_SUCH_TABLE',
        });
      }
      if (!table)
        statements.push({ sql: obj.sql, bindings: obj.bindings ?? [] });
      obj.response = [table ? [] : { affectedRows: 1 }, undefined];
      return obj;
    };
    return { knex, statements };
  };

  it('flags although hasTable() says the tables are missing', async () => {
    const { knex, statements } = build();
    expect(await knex.schema.hasTable('ob_payment_intents')).toBe(false);
    await rerunMigration.up(knex);
    expect(statements).toHaveLength(1);
    const [{ sql, bindings }] = statements;
    expect(sql).toMatch(/^update `OB_PAYMENT_INTENTS` set /);
    expect(bindings).toEqual([
      true,
      PAYMENT_VOIDED_REVIEW_REASON,
      'succeeded',
      '',
      'PaymentReceive',
    ]);
  });

  it('only matches settled, unannotated intents whose payment was voided after any review', async () => {
    const { knex, statements } = build();
    await rerunMigration.up(knex);
    const { sql } = statements[0];
    expect(sql).toContain('`STATUS` = ?');
    expect(sql).toContain('(`REVIEW_REASON` is null or `REVIEW_REASON` = ?)');
    expect(sql).toContain(
      '`OB_DOCUMENT_VOIDS`.`DOCUMENT_ID` = `OB_PAYMENT_INTENTS`.`PAYMENT_RECEIVED_ID`',
    );
    expect(sql).toContain(
      '(`OB_PAYMENT_INTENTS`.`REVIEWED_AT` is null or `OB_DOCUMENT_VOIDS`.`VOIDED_AT` > `OB_PAYMENT_INTENTS`.`REVIEWED_AT`)',
    );
    // A lower-case table name anywhere is an unknown table on case-sensitive MySQL.
    expect(sql).not.toMatch(/ob_(payment_intents|document_voids)/);
  });

  it.each(['OB_PAYMENT_INTENTS', 'OB_DOCUMENT_VOIDS'])(
    'skips a tenant without %s',
    async (table) => {
      const { knex, statements } = build([table]);
      await rerunMigration.up(knex);
      expect(statements).toEqual([]);
    },
  );

  it('does not take another database error for a missing table', async () => {
    const { knex, statements } = build([], 'ER_LOCK_WAIT_TIMEOUT');
    await expect(rerunMigration.up(knex)).rejects.toMatchObject({
      code: 'ER_LOCK_WAIT_TIMEOUT',
    });
    expect(statements).toEqual([]);
  });

  it('down() is a no-op', async () => {
    await expect(rerunMigration.down()).resolves.toBeUndefined();
  });
});
