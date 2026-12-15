import type { Knex } from 'knex';
import * as revaluations from '@/database/tenant/migrations/20261230120100_ob_fx_revaluations';
import * as postedDate from '@/database/tenant/migrations/20261230120300_ob_fx_revaluation_posted_date';

/**
 * Evenbooks M8-FX slice 3: the 1b revaluation migrations are re-run safe.
 * A stack where they were partially applied (table there, column there, index
 * missing, ...) migrates again without "already exists" errors. A fake knex
 * keeps the schema state and records what each run does.
 */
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
    hasTable: async () => state.table,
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
      select: async () => list.map((r) => ({ ...r })),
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
  knex.raw = async (sql: string, bindings: string[] = []) => {
    expect(sql).toMatch(/SHOW INDEX FROM/);
    const name = bindings[0];
    const present =
      name === 'ob_fx_revaluations_date_index' ? state.dateIndex : state.index;
    return [present ? [{ Key_name: name }] : []];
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
