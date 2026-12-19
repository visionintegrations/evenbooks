const migration = require('@/database/system/migrations/20261222000001_ob_payment_links_link_id_unique.js');
const feedback = require('@/database/system/migrations/20261221000001_ob_feedback.js');

/**
 * The link_id unique index is added whatever the case of the table (knex.schema.hasTable() is
 * case-blind to the engine's mapper), once, and never over duplicate values.
 */
interface State {
  table: boolean;
  indexes: Array<{ Key_name: string; Non_unique: number; Column_name: string }>;
  duplicates: number;
}

const fakeKnex = (state: State) => {
  const calls: string[] = [];
  const knex: any = {
    raw: jest.fn(async (sql: string) => {
      if (sql.startsWith('SELECT 1 FROM')) {
        if (!state.table)
          throw Object.assign(new Error('no table'), {
            code: 'ER_NO_SUCH_TABLE',
          });
        return [[{ 1: 1 }]];
      }
      if (sql.startsWith('SHOW INDEX')) return [state.indexes];
      if (sql.startsWith('SELECT COUNT')) return [[{ n: state.duplicates }]];
      if (sql.startsWith('ALTER TABLE')) {
        calls.push('drop');
        state.indexes = [];
        return [];
      }
      throw new Error(`unexpected ${sql}`);
    }),
    schema: {
      alterTable: jest.fn(async () => {
        calls.push('add');
        state.indexes = [
          {
            Key_name: 'PAYMENT_LINKS_LINK_ID_UNIQUE',
            Non_unique: 0,
            Column_name: 'LINK_ID',
          },
        ];
      }),
    },
  };
  return { knex, calls };
};

describe('payment_links.link_id unique index migration', () => {
  it('adds the index when missing, then is a no-op on a second run', async () => {
    const s: State = { table: true, indexes: [], duplicates: 0 };
    const { knex, calls } = fakeKnex(s);
    await migration.up(knex);
    await migration.up(knex);
    expect(calls).toEqual(['add']);
  });

  it('is a no-op when the index exists in either case', async () => {
    for (const name of [
      'payment_links_link_id_unique',
      'PAYMENT_LINKS_LINK_ID_UNIQUE',
    ]) {
      const { knex, calls } = fakeKnex({
        table: true,
        indexes: [{ Key_name: name, Non_unique: 0, Column_name: 'LINK_ID' }],
        duplicates: 0,
      });
      await migration.up(knex);
      expect(calls).toEqual([]);
    }
  });

  it('stops with only a count, changing nothing, when duplicates exist', async () => {
    const { knex, calls } = fakeKnex({
      table: true,
      indexes: [],
      duplicates: 3,
    });
    await expect(migration.up(knex)).rejects.toThrow(/3 link_id value/);
    expect(calls).toEqual([]);
  });

  it('skips a missing table, and down drops only this index', async () => {
    const none = fakeKnex({ table: false, indexes: [], duplicates: 0 });
    await migration.up(none.knex);
    await migration.down(none.knex);
    expect(none.calls).toEqual([]);

    const other = fakeKnex({
      table: true,
      indexes: [{ Key_name: 'PRIMARY', Non_unique: 0, Column_name: 'ID' }],
      duplicates: 0,
    });
    await migration.down(other.knex);
    expect(other.calls).toEqual([]);

    const mine = fakeKnex({
      table: true,
      indexes: [
        {
          Key_name: 'PAYMENT_LINKS_LINK_ID_UNIQUE',
          Non_unique: 0,
          Column_name: 'LINK_ID',
        },
      ],
      duplicates: 0,
    });
    await migration.down(mine.knex);
    expect(mine.calls).toEqual(['drop']);
  });

  it('the feedback guard finds an existing table without schema.hasTable', async () => {
    const knex: any = {
      raw: jest.fn(async () => [[{ 1: 1 }]]),
      schema: {
        hasTable: jest.fn(async () => false),
        hasColumn: jest.fn(async () => true),
        alterTable: jest.fn(),
        createTable: jest.fn(),
      },
    };
    await feedback.up(knex);
    expect(knex.schema.createTable).not.toHaveBeenCalled();
  });
});
