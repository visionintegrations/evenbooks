// Its own module, so that names are not shared with the other migration specs.
export {};

const migration = require('@/database/system/migrations/20261226000001_ob_users_email_proven_at.js');

const fakeKnex = (hasColumn: boolean) => {
  const calls: string[] = [];
  const knex: any = Object.assign(jest.fn(), {
    schema: {
      hasColumn: async () => hasColumn,
      alterTable: async (_name: string, build: (t: any) => void) =>
        build({
          dateTime: () => ({ nullable: () => calls.push('add') }),
          dropColumn: () => calls.push('drop'),
        }),
    },
  });
  return { knex, calls };
};

describe('users.email_proven_at migration', () => {
  it('adds the column and leaves every login without a proof', async () => {
    const { knex, calls } = fakeKnex(false);
    await migration.up(knex);
    expect(calls).toEqual(['add']);
    // No table is read or written.
    expect(knex).not.toHaveBeenCalled();
  });

  it('changes nothing when run again, up or down', async () => {
    const added = fakeKnex(true);
    await migration.up(added.knex);
    expect(added.calls).toEqual([]);
    await migration.down(added.knex);
    expect(added.calls).toEqual(['drop']);

    const gone = fakeKnex(false);
    await migration.down(gone.knex);
    expect(gone.calls).toEqual([]);
  });
});
