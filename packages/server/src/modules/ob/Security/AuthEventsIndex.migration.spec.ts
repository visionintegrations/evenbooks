const migration = require('@/database/system/migrations/20261224000001_ob_auth_events_event_index.js');

const fakeKnex = (table: boolean, names: string[]) => {
  const calls: string[] = [];
  const knex: any = {
    raw: jest.fn(async (sql: string) => {
      if (sql.startsWith('SELECT 1 FROM')) {
        if (table) return [[]];
        throw Object.assign(new Error('x'), { code: 'ER_NO_SUCH_TABLE' });
      }
      if (sql.startsWith('SHOW INDEX'))
        return [names.map((Key_name) => ({ Key_name }))];
      if (sql.startsWith('ALTER TABLE')) {
        calls.push('drop');
        names.length = 0;
        return [];
      }
      throw new Error(`unexpected ${sql}`);
    }),
    schema: {
      alterTable: jest.fn(async (_name: string, build: (t: any) => void) => {
        build({
          index: (cols: string[], name: string) => {
            calls.push(`add ${cols.join()}`);
            names.push(name.toUpperCase());
          },
        });
      }),
    },
  };
  return { knex, calls };
};

describe('ob_auth_events.event index migration', () => {
  it('adds the index once and drops it once', async () => {
    const { knex, calls } = fakeKnex(true, ['PRIMARY']);
    await migration.up(knex);
    await migration.up(knex);
    expect(calls).toEqual(['add event']);
    await migration.down(knex);
    await migration.down(knex);
    expect(calls).toEqual(['add event', 'drop']);
  });

  it('does nothing without the table', async () => {
    const { knex, calls } = fakeKnex(false, []);
    await migration.up(knex);
    await migration.down(knex);
    expect(calls).toEqual([]);
  });

  it('accepts an index another run added first, and rethrows other errors', async () => {
    const { knex } = fakeKnex(true, []);
    knex.schema.alterTable.mockRejectedValueOnce({ code: 'ER_DUP_KEYNAME' });
    await expect(migration.up(knex)).resolves.toBeUndefined();
    knex.schema.alterTable.mockRejectedValueOnce({ code: 'ER_OTHER' });
    await expect(migration.up(knex)).rejects.toEqual({ code: 'ER_OTHER' });
  });
});

export {};
