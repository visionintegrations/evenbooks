import knexFactory, { type Knex } from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import * as revaluations from '@/database/tenant/migrations/20261230120100_ob_fx_revaluations';
import * as postedDate from '@/database/tenant/migrations/20261230120300_ob_fx_revaluation_posted_date';
import * as widen from '@/database/tenant/migrations/20261230120200_widen_exchange_rate_columns';

/**
 * Evenbooks M8-FX slice 3: the 1b revaluation migrations are re-run safe.
 * A stack where they were partially applied (table there, column there, index
 * missing, ...) migrates again without "already exists" errors. A fake knex
 * keeps the schema state and records what each run does.
 *
 * Raw SQL is compiled by a real knex with the engine's identifier mapper
 * (knexSnakeCaseMappers upperCase, as TenancyDB uses), and the fake database
 * knows the table only by its mapped name OB_FX_REVALUATIONS, as case-sensitive
 * MySQL does: a hand-written `ob_fx_revaluations` gets ER_NO_SUCH_TABLE.
 * schema.hasTable() is false there too (its information_schema binding skips
 * the mapper), so the migrations must not rely on it.
 */
const mapped = knexFactory({
  client: 'mysql2',
  ...knexSnakeCaseMappers({ upperCase: true }),
});
const REAL_TABLE = 'OB_FX_REVALUATIONS';
/** Query rows come back camelCased (postProcessResponse), e.g. postedDate. */
const { postProcessResponse } = knexSnakeCaseMappers({ upperCase: true });
const noSuchTable = (name: string) =>
  Object.assign(new Error(`ER_NO_SUCH_TABLE: Table '${name}' doesn't exist`), {
    code: 'ER_NO_SUCH_TABLE',
    errno: 1146,
  });
interface State {
  table: boolean;
  column: boolean;
  index: boolean;
  /** The plain index on `date` (1b table migration). */
  dateIndex?: boolean;
  rows: Array<{
    id: number;
    date: string;
    voided_at: null | string;
    posted_date: null | string;
  }>;
}

const fakeKnex = (state: State) => {
  const calls: string[] = [];
  const tableBuilder = {
    increments: () => tableBuilder,
    date: (name: string) => {
      if (name === 'posted_date') {
        if (state.column) throw new Error('Duplicate column posted_date');
        state.column = true;
        calls.push('add posted_date');
      }
      return tableBuilder;
    },
    string: () => tableBuilder,
    decimal: () => tableBuilder,
    text: () => tableBuilder,
    integer: () => tableBuilder,
    datetime: () => tableBuilder,
    timestamps: () => tableBuilder,
    index: () => {
      if (state.dateIndex) throw new Error('Duplicate key name');
      state.dateIndex = true;
      calls.push('add date index');
      return tableBuilder;
    },
    unsigned: () => tableBuilder,
    notNullable: () => tableBuilder,
    nullable: () => tableBuilder,
    defaultTo: () => tableBuilder,
    unique: () => {
      if (state.index) throw new Error('Duplicate key name');
      state.index = true;
      calls.push('add unique');
      return tableBuilder;
    },
    dropUnique: () => {
      if (!state.index)
        throw new Error("Can't DROP index; check that it exists");
      state.index = false;
      calls.push('drop unique');
      return tableBuilder;
    },
    dropColumn: () => {
      if (!state.column) throw new Error("Can't DROP column");
      state.column = false;
      calls.push('drop posted_date');
      return tableBuilder;
    },
  };
  const schema = {
    // Case-sensitive MySQL: knex's hasTable never finds the mapped table.
    hasTable: async () => false,
    hasColumn: async (_t: string, c: string) =>
      c === 'posted_date' ? state.column : state.table,
    createTable: async (_n: string, cb: (t: any) => void) => {
      if (state.table) throw new Error('Table already exists');
      state.table = true;
      calls.push('create table');
      cb(tableBuilder);
    },
    alterTable: async (_n: string, cb: (t: any) => void) => {
      if (!state.table) throw new Error('No such table');
      cb(tableBuilder);
    },
    dropTableIfExists: async () => {
      state.table = false;
      calls.push('drop table');
    },
  };
  const query = (rows: State['rows']) => {
    let list = [...rows];
    const q: any = {
      whereNull: (col: string) => {
        list = list.filter((r: any) => r[col] == null);
        return q;
      },
      whereNotNull: (col: string) => {
        list = list.filter((r: any) => r[col] != null);
        return q;
      },
      orderBy: () => {
        list.sort((a, b) => b.id - a.id);
        return q;
      },
      select: async () => postProcessResponse(list.map((r) => ({ ...r }))),
      where: (_c: string, id: number) => ({
        update: async () => {
          const row = rows.find((r) => r.id === id)!;
          row.posted_date = row.date;
          calls.push(`backfill ${id}`);
        },
      }),
    };
    return q;
  };
  const knex: any = (table: string) => {
    expect(table).toBe('ob_fx_revaluations');
    return query(state.rows);
  };
  knex.schema = schema;
  knex.ref = (c: string) => c;
  knex.raw = async (sql: string, bindings: any[] = []) => {
    const compiled = mapped.raw(sql, bindings).toQuery();
    const from = /from\s+`([^`]+)`/i.exec(compiled)?.[1];
    if (from !== REAL_TABLE || !state.table) throw noSuchTable(String(from));
    if (/^\s*show index/i.test(compiled)) {
      const keys: string[] = [];
      if (state.dateIndex) keys.push('OB_FX_REVALUATIONS_DATE_INDEX');
      if (state.index) keys.push('OB_FX_REVALUATIONS_POSTED_DATE_UNIQUE');
      return [keys.map((k) => ({ Key_name: k })), []];
    }
    if (/^\s*select 1 from/i.test(compiled)) return [[], []];
    throw new Error(`unexpected raw SQL: ${compiled}`);
  };
  return { knex: knex as Knex, calls };
};

const fresh = (): State => ({
  table: false,
  column: false,
  index: false,
  rows: [],
});

describe('FX 1b migrations are re-run safe', () => {
  it('fresh database through the real identifier mapper: no ER_NO_SUCH_TABLE', async () => {
    const state = fresh();
    const { knex, calls } = fakeKnex(state);
    await expect(revaluations.up(knex)).resolves.toBeUndefined();
    await expect(postedDate.up(knex)).resolves.toBeUndefined();
    expect(calls).toEqual([
      'create table',
      'add date index',
      'add posted_date',
      'add unique',
    ]);
  });

  it('posted_date migration on a database without the table does nothing', async () => {
    const state = fresh();
    const { knex, calls } = fakeKnex(state);
    await expect(postedDate.up(knex)).resolves.toBeUndefined();
    await expect(postedDate.down(knex)).resolves.toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('a concurrent index creation (ER_DUP_KEYNAME) is not an error', async () => {
    const state: State = { ...fresh(), table: true, dateIndex: false };
    const { knex } = fakeKnex(state);
    const alter = knex.schema.alterTable;
    (knex.schema as any).alterTable = async () => {
      state.dateIndex = true;
      throw Object.assign(new Error('Duplicate key name'), {
        code: 'ER_DUP_KEYNAME',
        errno: 1061,
      });
    };
    await expect(revaluations.up(knex)).resolves.toBeUndefined();
    (knex.schema as any).alterTable = alter;
  });

  it('fresh database: creates the table, column and unique index once', async () => {
    const state = fresh();
    const { knex, calls } = fakeKnex(state);
    await revaluations.up(knex);
    await postedDate.up(knex);
    expect(calls).toEqual([
      'create table',
      'add date index',
      'add posted_date',
      'add unique',
    ]);
  });

  it('table there but its date index missing: adds only the index', async () => {
    const state: State = { ...fresh(), table: true, dateIndex: false };
    const { knex, calls } = fakeKnex(state);
    await revaluations.up(knex);
    expect(calls).toEqual(['add date index']);
    calls.length = 0;
    await revaluations.up(knex);
    expect(calls).toEqual([]);
  });

  it('running both twice succeeds and changes nothing the second time', async () => {
    const state = fresh();
    const { knex, calls } = fakeKnex(state);
    await revaluations.up(knex);
    await postedDate.up(knex);
    calls.length = 0;
    await revaluations.up(knex);
    await postedDate.up(knex);
    expect(calls).toEqual([]);
    expect(state).toMatchObject({
      table: true,
      column: true,
      index: true,
      dateIndex: true,
    });
  });

  it('partially applied (column added, index missing): adds only the index', async () => {
    const state: State = {
      table: true,
      column: true,
      index: false,
      rows: [
        {
          id: 1,
          date: '2026-11-30',
          voided_at: null,
          posted_date: '2026-11-30',
        },
        { id: 2, date: '2026-12-31', voided_at: null, posted_date: null },
      ],
    };
    const { knex, calls } = fakeKnex(state);
    await postedDate.up(knex);
    expect(calls).toEqual(['backfill 2', 'add unique']);
  });

  it('backfill keeps one posted run per date even when re-run', async () => {
    const state: State = {
      table: true,
      column: true,
      index: false,
      rows: [
        { id: 1, date: '2026-11-30', voided_at: null, posted_date: null },
        {
          id: 3,
          date: '2026-11-30',
          voided_at: null,
          posted_date: '2026-11-30',
        },
      ],
    };
    const { knex, calls } = fakeKnex(state);
    await postedDate.up(knex);
    // Run 3 already holds 2026-11-30: run 1 is not backfilled (would break the unique index).
    expect(calls).toEqual(['add unique']);
  });

  it('down() is guarded: runs on a partially applied or empty schema', async () => {
    const state: State = { table: true, column: true, index: false, rows: [] };
    const { knex, calls } = fakeKnex(state);
    await postedDate.down(knex);
    await postedDate.down(knex);
    await revaluations.down(knex);
    await revaluations.down(knex);
    expect(calls).toEqual(['drop posted_date', 'drop table', 'drop table']);
    const empty = fakeKnex(fresh());
    await expect(postedDate.down(empty.knex)).resolves.toBeUndefined();
  });
});

describe('FX exchange-rate widening keeps each column definition', () => {
  it('reads the column of the mapped (UPPER_SNAKE) table, so NOT NULL and the default stay', async () => {
    const altered: string[] = [];
    const knex: any = {
      schema: {
        hasColumn: async (t: string) => t === 'sales_invoices',
      },
      raw: (sql: string, bindings: any[] = []) => {
        const compiled = mapped.raw(sql, bindings).toQuery();
        if (/information_schema\.COLUMNS/i.test(compiled)) {
          // Case-sensitive MySQL: the table is SALES_INVOICES; a plain
          // `TABLE_NAME = 'sales_invoices'` matches nothing.
          const insensitive = /UPPER\(TABLE_NAME\)\s*=\s*UPPER\(/i.test(sql);
          const [table] = bindings;
          const hit = insensitive
            ? String(table).toUpperCase() === 'SALES_INVOICES'
            : table === 'SALES_INVOICES';
          return Promise.resolve([
            hit
              ? [
                  {
                    nullable: 'NO',
                    dflt: '1.000000000',
                    type: 'decimal(13,9) unsigned',
                    comment: '',
                  },
                ]
              : [],
            [],
          ]);
        }
        const q: any = Promise.resolve([[], []]);
        q.toQuery = () => compiled;
        if (/^ALTER/.test(compiled)) altered.push(compiled);
        return q;
      },
    };
    await widen.up(knex);
    expect(altered).toEqual([
      "ALTER TABLE `SALES_INVOICES` MODIFY `EXCHANGE_RATE` DECIMAL(19,9) UNSIGNED NOT NULL DEFAULT '1.000000000'",
    ]);
  });
});
