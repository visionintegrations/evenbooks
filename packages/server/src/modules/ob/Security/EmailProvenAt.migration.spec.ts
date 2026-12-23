// Its own module, so that names are not shared with the other migration specs.
export {};

const migration = require('@/database/system/migrations/20261226000001_ob_users_email_proven_at.js');

const fakeKnex = (hasColumn: boolean) => {
  const calls: string[] = [];
  const users: any = {
    whereNotNull: jest.fn(() => users),
    where: jest.fn(() => users),
    update: jest.fn(async () => calls.push('update')),
  };
  const knex: any = Object.assign(
    jest.fn(() => users),
    {
      fn: { now: () => 'now' },
      schema: {
        hasColumn: async () => hasColumn,
        alterTable: async (_name: string, build: (t: any) => void) =>
          build({
            dateTime: () => ({ nullable: () => calls.push('add') }),
            dropColumn: () => calls.push('drop'),
          }),
      },
    },
  );
  return { knex, calls, users };
};

describe('users.email_proven_at migration', () => {
  it('adds the column and marks only logins with Google and no password', async () => {
    const { knex, calls, users } = fakeKnex(false);
    await migration.up(knex);
    expect(calls).toEqual(['add', 'update']);
    expect(users.whereNotNull).toHaveBeenCalledWith('google_id');

    const password: any = {};
    password.whereNull = jest.fn(() => password);
    password.orWhere = jest.fn(() => password);
    users.where.mock.calls[0][0](password);
    expect(password.whereNull).toHaveBeenCalledWith('password');
    expect(password.orWhere).toHaveBeenCalledWith('password', '');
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
