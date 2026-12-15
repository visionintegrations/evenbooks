import * as fs from 'fs';
import * as path from 'path';
import knexFactory, { type Knex } from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import * as restore from '@/database/tenant/migrations/20261231120100_restore_exchange_rate_column_defaults';

/**
 * Evenbooks M8-FX: 20261231120100 restores the NOT NULL / DEFAULT 1 that
 * 20261230120200 dropped from Evenbooks' exchange rate columns.
 *
 * Raw SQL is compiled by a real knex with the engine's identifier mapper
 * (knexSnakeCaseMappers upperCase, as TenancyDB uses). The fake database knows
 * tables only by their mapped names (OB_PURCHASE_ORDERS), as case-sensitive
 * MySQL does: a hand-written lowercase name gets ER_NO_SUCH_TABLE.
 */
const mapped = knexFactory({
  client: 'mysql2',
  ...knexSnakeCaseMappers({ upperCase: true }),
});
const { postProcessResponse } = knexSnakeCaseMappers({ upperCase: true });
const realName = (table: string) =>
  mapped.raw('??', [table]).toQuery().replace(/`/g, '');

interface Column {
  type: string;
  nullable: boolean;
  dflt: string | null;
}
interface Row {
  id: number;
  currency_code: string | null;
  exchange_rate: number | null;
}
interface Table {
  column?: Column;
  rows: Row[];
}
type Db = Record<string, Table>;

const DAMAGED: Column = { type: 'decimal(19,9)', nullable: true, dflt: null };
const correct = (nullable: boolean): Column => ({
  type: 'decimal(19,9)',
  nullable,
  dflt: '1.000000000',
});

const fakeKnex = (db: Db, seededCurrencies: string[] = ['USD']) => {
  const calls: string[] = [];
  const builder = (table: string) => {
    const name = realName(table);
    const filters: Array<(r: any) => boolean> = [];
    const rowsOf = () => {
      if (table === 'accounts') {
        return seededCurrencies.map((c, i) => ({
          id: i + 1,
          currency_code: c,
          seeded_at: '2026-01-01',
        }));
      }
      if (!db[name]) throw new Error(`no table ${name}`);
      return db[name].rows as any[];
    };
    const q: any = {
      whereNull: (c: string) => {
        filters.push((r) => r[c] == null);
        return q;
      },
      whereIn: (c: string, values: unknown[]) => {
        filters.push((r) => values.includes(r[c]));
        return q;
      },
      whereNotNull: (c: string) => {
        filters.push((r) => r[c] != null);
        return q;
      },
      select: async (...cols: string[]) =>
        postProcessResponse(
          rowsOf()
            .filter((r) => filters.every((f) => f(r)))
            .map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))),
        ),
      distinct: async (c: string) =>
        postProcessResponse(
          [
            ...new Set(
              rowsOf()
                .filter((r) => filters.every((f) => f(r)))
                .map((r) => r[c]),
            ),
          ].map((v) => ({ [c]: v })),
        ),
      update: async (values: Record<string, unknown>) => {
        const hit = rowsOf().filter((r) => filters.every((f) => f(r)));
        hit.forEach((r) => Object.assign(r, values));
        calls.push(`update ${name} ${hit.map((r) => r.id).join(',')}`);
        return hit.length;
      },
    };
    return q;
  };
  const knex: any = builder;
  knex.raw = (sql: string, bindings: any[] = []) => {
    const compiled = mapped.raw(sql, bindings).toQuery();
    if (/^\s*select database\(\)/i.test(compiled)) {
      return Promise.resolve([
        postProcessResponse([{ db: 'tenant_db_test' }]),
        [],
      ]);
    }
    // Used by the migration to quote a comment: a real knex Raw.
    if (!/^\s*(show|alter)/i.test(compiled)) return mapped.raw(sql, bindings);
    const table = /(?:from|table)\s+`([^`]+)`/i.exec(compiled)?.[1] ?? '';
    const t = db[table];
    if (!t) {
      return Promise.reject(
        Object.assign(new Error(`ER_NO_SUCH_TABLE: ${table}`), {
          code: 'ER_NO_SUCH_TABLE',
          errno: 1146,
        }),
      );
    }
    if (/^\s*show full columns/i.test(compiled)) {
      const fields = [
        { Field: 'ID', Type: 'int unsigned', Null: 'NO', Default: null },
      ];
      if (t.column) {
        fields.push({
          Field: 'EXCHANGE_RATE',
          Type: t.column.type,
          Null: t.column.nullable ? 'YES' : 'NO',
          Default: t.column.dflt,
          Comment: '',
        } as any);
      }
      return Promise.resolve([postProcessResponse(fields), []]);
    }
    const m =
      /^\s*alter table `([^`]+)` modify `EXCHANGE_RATE` (decimal\(19,9\)) (NOT NULL|NULL) DEFAULT 1\s*$/i.exec(
        compiled,
      );
    if (!m || !t.column) throw new Error(`unexpected raw SQL: ${compiled}`);
    if (m[3] === 'NOT NULL' && t.rows.some((r) => r.exchange_rate == null)) {
      throw new Error('Data truncated: NULL in a NOT NULL column');
    }
    t.column = {
      type: m[2].toLowerCase(),
      nullable: m[3] === 'NULL',
      dflt: '1.000000000',
    };
    calls.push(`alter ${table} ${m[3]} DEFAULT 1`);
    return Promise.resolve([[], []]);
  };
  return { knex: knex as Knex, calls };
};

const damagedDb = (): Db => ({
  OB_PURCHASE_ORDERS: {
    column: { ...DAMAGED },
    rows: [
      { id: 1, currency_code: 'USD', exchange_rate: 1 },
      { id: 2, currency_code: 'USD', exchange_rate: null },
    ],
  },
  RECURRING_INVOICES: {
    column: { ...DAMAGED },
    rows: [{ id: 7, currency_code: null, exchange_rate: null }],
  },
  RECURRING_JOURNALS: {
    column: { ...DAMAGED },
    rows: [{ id: 3, currency_code: 'usd', exchange_rate: null }],
  },
});

interface RateDefinition {
  table: string;
  column: string;
  notNullable: boolean;
}

/**
 * Exchange rate columns a migration source defines with NOT NULL or a default.
 * Each `decimal('<name>exchange_rate'` definition runs to the end of its
 * statement (the next `;` or the `})` closing its table callback), so chains
 * split over several lines are read whole.
 */
const scanRateDefinitions = (src: string): RateDefinition[] => {
  const found: RateDefinition[] = [];
  const re =
    /(?:createTable|alterTable|\.table)\(\s*'(\w+)'|decimal\(\s*'(\w*exchange_rate)'((?:(?!;|\}\))[\s\S])*)/g;
  let table = '';
  for (const m of src.matchAll(re)) {
    if (m[1]) {
      table = m[1];
      continue;
    }
    const tail = m[3];
    if (!/\.defaultTo\(|\.notNullable\(\)/.test(tail)) continue;
    found.push({
      table,
      column: m[2],
      notNullable: /\.notNullable\(\)/.test(tail),
    });
  }
  return found;
};

describe('restore exchange rate column defaults migration', () => {
  it('fixes damaged columns and sets home-currency NULL rates to 1', async () => {
    const db = damagedDb();
    const { knex, calls } = fakeKnex(db);
    await restore.up(knex);
    expect(calls).toEqual([
      'update RECURRING_INVOICES 7',
      'alter RECURRING_INVOICES NULL DEFAULT 1',
      'update RECURRING_JOURNALS 3',
      'alter RECURRING_JOURNALS NULL DEFAULT 1',
      'update OB_PURCHASE_ORDERS 2',
      'alter OB_PURCHASE_ORDERS NOT NULL DEFAULT 1',
    ]);
    expect(db.OB_PURCHASE_ORDERS.column).toEqual(correct(false));
    expect(db.RECURRING_INVOICES.column).toEqual(correct(true));
    expect(db.RECURRING_JOURNALS.column).toEqual(correct(true));
    for (const t of Object.values(db)) {
      expect(t.rows.every((r) => r.exchange_rate === 1)).toBe(true);
    }
  });

  it('already-correct columns: no ALTER and no UPDATE', async () => {
    const db: Db = {
      OB_PURCHASE_ORDERS: { column: correct(false), rows: [] },
      RECURRING_INVOICES: {
        column: correct(true),
        rows: [{ id: 1, currency_code: 'EUR', exchange_rate: 1.1 }],
      },
      RECURRING_JOURNALS: { column: correct(true), rows: [] },
    };
    const { knex, calls } = fakeKnex(db);
    await restore.up(knex);
    expect(calls).toEqual([]);
  });

  it('a missing table or column is skipped', async () => {
    const db: Db = {
      OB_PURCHASE_ORDERS: { column: { ...DAMAGED }, rows: [] },
      RECURRING_JOURNALS: { rows: [] },
    };
    const { knex, calls } = fakeKnex(db);
    await expect(restore.up(knex)).resolves.toBeUndefined();
    expect(calls).toEqual(['alter OB_PURCHASE_ORDERS NOT NULL DEFAULT 1']);
  });

  it('a second run is a no-op', async () => {
    const db = damagedDb();
    const { knex, calls } = fakeKnex(db);
    await restore.up(knex);
    calls.length = 0;
    await restore.up(knex);
    expect(calls).toEqual([]);
  });

  it('a NULL rate on a foreign-currency purchase order stops the migration, rate left NULL', async () => {
    const db = damagedDb();
    db.OB_PURCHASE_ORDERS.rows.push(
      { id: 5, currency_code: 'EUR', exchange_rate: null },
      { id: 6, currency_code: 'GBP', exchange_rate: null },
    );
    const { knex, calls } = fakeKnex(db);
    await expect(restore.up(knex)).rejects.toThrow(
      /ob_purchase_orders\.exchange_rate in database tenant_db_test: 2 row\(s\) in a foreign currency have no exchange rate \(ids: 5, 6\)/,
    );
    expect(calls).not.toContain('update OB_PURCHASE_ORDERS 2,5,6');
    expect(calls.some((c) => c.includes('OB_PURCHASE_ORDERS'))).toBe(false);
    expect(db.OB_PURCHASE_ORDERS.rows.map((r) => r.exchange_rate)).toEqual([
      1,
      null,
      null,
      null,
    ]);
  });

  it('the error lists at most 20 row ids', async () => {
    const db = damagedDb();
    for (let id = 100; id < 125; id += 1) {
      db.OB_PURCHASE_ORDERS.rows.push({
        id,
        currency_code: 'EUR',
        exchange_rate: null,
      });
    }
    const { knex } = fakeKnex(db);
    await expect(restore.up(knex)).rejects.toThrow(
      /25 row\(s\).*\(ids: 100, 101, .*, 119, and 5 more\)/,
    );
  });

  it('base currency unknown: a NULL rate with a currency code stops the migration on purchase orders', async () => {
    const db = damagedDb();
    const { knex } = fakeKnex(db, ['USD', 'EUR']);
    // The recurring journal's coded NULL row only warns (covered below).
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    await expect(restore.up(knex)).rejects.toThrow(
      /ob_purchase_orders\.exchange_rate in database tenant_db_test: 1 row\(s\) .* \(base currency unknown\) \(ids: 2\)/,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  describe('nullable recurring templates', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    it('a foreign-currency NULL rate is left NULL with a warning; home rows get 1; the column is fixed', async () => {
      const db = damagedDb();
      db.RECURRING_INVOICES.rows.push(
        { id: 8, currency_code: 'EUR', exchange_rate: null },
        { id: 9, currency_code: 'USD', exchange_rate: null },
      );
      db.RECURRING_JOURNALS.rows.push({
        id: 4,
        currency_code: 'GBP',
        exchange_rate: null,
      });
      const { knex, calls } = fakeKnex(db);
      await expect(restore.up(knex)).resolves.toBeUndefined();
      expect(calls).toEqual([
        'update RECURRING_INVOICES 7,9',
        'alter RECURRING_INVOICES NULL DEFAULT 1',
        'update RECURRING_JOURNALS 3',
        'alter RECURRING_JOURNALS NULL DEFAULT 1',
        'update OB_PURCHASE_ORDERS 2',
        'alter OB_PURCHASE_ORDERS NOT NULL DEFAULT 1',
      ]);
      expect(
        db.RECURRING_INVOICES.rows.map((r) => [r.id, r.exchange_rate]),
      ).toEqual([
        [7, 1],
        [8, null],
        [9, 1],
      ]);
      expect(
        db.RECURRING_JOURNALS.rows.map((r) => [r.id, r.exchange_rate]),
      ).toEqual([
        [3, 1],
        [4, null],
      ]);
      expect(db.RECURRING_INVOICES.column).toEqual(correct(true));
      expect(db.RECURRING_JOURNALS.column).toEqual(correct(true));
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0][0]).toMatch(
        /recurring_invoices\.exchange_rate in database tenant_db_test: 1 row\(s\) .*\(ids: 8\)\. Left NULL/,
      );
      expect(warn.mock.calls[1][0]).toMatch(
        /recurring_journals\.exchange_rate in database tenant_db_test: 1 row\(s\) .*\(ids: 4\)/,
      );
    });

    it('base currency unknown: coded NULL rows are left NULL with a warning, uncoded rows get 1', async () => {
      const db = damagedDb();
      db.OB_PURCHASE_ORDERS.rows = [];
      const { knex, calls } = fakeKnex(db, ['USD', 'EUR']);
      await expect(restore.up(knex)).resolves.toBeUndefined();
      expect(calls).toContain('update RECURRING_INVOICES 7');
      expect(calls).not.toContain('update RECURRING_JOURNALS 3');
      expect(db.RECURRING_JOURNALS.rows[0].exchange_rate).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /recurring_journals.*base currency unknown.*ids: 3/,
        ),
      );
    });
  });

  it('down() is a no-op', async () => {
    await expect(restore.down()).resolves.toBeUndefined();
  });

  it('covers every table whose creating migration gave the rate NOT NULL or a default', () => {
    const dir = path.join(__dirname, '../../../database/tenant/migrations');
    const found: RateDefinition[] = [];
    for (const file of fs.readdirSync(dir).sort()) {
      if (/widen_exchange_rate_columns|restore_exchange_rate/.test(file)) {
        continue;
      }
      found.push(
        ...scanRateDefinitions(fs.readFileSync(path.join(dir, file), 'utf8')),
      );
    }
    expect(found).toEqual(
      restore.RATE_COLUMNS.map(({ table, column, notNullable }) => ({
        table,
        column,
        notNullable,
      })),
    );
  });

  describe('migration scanner', () => {
    it('reads a definition chained over several lines', () => {
      const src = `
        knex.schema
          .table('contacts', (table) => {
            table
              .decimal('opening_balance_exchange_rate', 13, 9)
              .notNullable()
              .defaultTo(1)
              .after('opening_balance_at');
          })
          .table('bills', (table) => {
            table.decimal('exchange_rate', 13, 9).after('currency_code');
          })
          .createTable('quotes', (table) => {
            table
              .decimal('exchange_rate', 13, 9)
              .defaultTo(1);
          });`;
      expect(scanRateDefinitions(src)).toEqual([
        {
          table: 'contacts',
          column: 'opening_balance_exchange_rate',
          notNullable: true,
        },
        { table: 'quotes', column: 'exchange_rate', notNullable: false },
      ]);
    });

    it('stops at the end of the statement', () => {
      const src = `
        knex.schema.table('bills', (table) => {
          table.decimal('exchange_rate', 13, 9);
          table.decimal('total', 13, 3).notNullable().defaultTo(0);
        })`;
      expect(scanRateDefinitions(src)).toEqual([]);
    });
  });
});
