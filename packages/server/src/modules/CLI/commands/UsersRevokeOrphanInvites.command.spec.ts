import Knex from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { UsersRevokeOrphanInvitesCommand } from './UsersRevokeOrphanInvites.command';

interface Statement {
  sql: string;
  bindings: unknown[];
}
type Answer = (statement: Statement) => unknown;

/** A real query builder whose statements are answered here, not by a server. */
const fakeKnex = (answer: Answer) => {
  const knex = Knex({
    client: 'mysql2',
    ...knexSnakeCaseMappers({ upperCase: true }),
  });
  const statements: Statement[] = [];
  const destroy = jest.fn().mockResolvedValue(undefined);
  Object.assign(knex.client, {
    acquireConnection: async () => ({}),
    releaseConnection: async () => undefined,
    destroy,
    _query: async (_connection: unknown, query: any) => {
      const statement = { sql: query.sql, bindings: query.bindings ?? [] };
      statements.push(statement);
      query.response = [answer(statement), []];
      return query;
    },
  });
  return { knex, statements, destroy };
};

describe('UsersRevokeOrphanInvitesCommand', () => {
  const setup = (
    pending: Array<Record<string, unknown>> | Error,
    tenants = [{ ID: 7, ORGANIZATION_ID: 'org-a' }],
  ) => {
    const system = fakeKnex(({ sql }) =>
      sql.startsWith('select') ? tenants : { affectedRows: 2 },
    );
    const tenant = fakeKnex(() => {
      if (pending instanceof Error) throw pending;
      return pending;
    });
    const command: any = new UsersRevokeOrphanInvitesCommand({} as any);
    command.initSystemKnex = () => system.knex;
    command.initTenantKnex = jest.fn(() => tenant.knex);
    command.log = jest.fn();
    command.success = jest.fn();
    command.exit = jest.fn();
    return { command, system, tenant };
  };
  /** The deletes of one company's invites; the last one prunes by age. */
  const revokes = (statements: Statement[]) =>
    statements.filter(({ sql }) => sql.includes('`TENANT_ID` = ?'));

  it('keeps a pending invitation that has no account link', async () => {
    const { command, system, tenant } = setup([
      { EMAIL: 'pending@example.com', SYSTEM_USER_ID: null },
    ]);
    await command.run();

    expect(command.initTenantKnex).toHaveBeenCalledWith('org-a');
    expect(tenant.statements[0].sql).toContain('`INVITE_ACCEPTED_AT` is null');
    expect(revokes(system.statements)).toEqual([
      {
        sql: 'delete from `USER_INVITES` where `TENANT_ID` = ? and (`EMAIL` is null or `EMAIL` not in (?))',
        bindings: [7, 'pending@example.com'],
      },
    ]);
    expect(command.exit).not.toHaveBeenCalled();
    expect(command.success).toHaveBeenCalledWith(
      'Revoked 2 orphan invite(s) and pruned 2 expired invite(s).',
    );
  });

  it('keeps an older invitation that only matches by its account link', async () => {
    const { command, system } = setup([
      { EMAIL: 'new@example.com', SYSTEM_USER_ID: null },
      { EMAIL: 'edited@example.com', SYSTEM_USER_ID: 10 },
    ]);
    await command.run();

    // Both must miss before an invitation counts as an orphan.
    expect(revokes(system.statements)).toEqual([
      {
        sql:
          'delete from `USER_INVITES` where `TENANT_ID` = ?' +
          ' and (`EMAIL` is null or `EMAIL` not in (?, ?))' +
          ' and (`USER_ID` is null or `USER_ID` not in (?))',
        bindings: [7, 'new@example.com', 'edited@example.com', 10],
      },
    ]);
  });

  it.each([
    ['nobody is pending', []],
    [
      'the company database is gone',
      Object.assign(new Error('gone'), { code: 'ER_BAD_DB_ERROR' }),
    ],
  ])(
    'revokes every invitation of the company, and no other, when %s',
    async (_name, pending) => {
      const { command, system, tenant } = setup(pending);
      await command.run();

      expect(revokes(system.statements)).toEqual([
        {
          sql: 'delete from `USER_INVITES` where `TENANT_ID` = ?',
          bindings: [7],
        },
      ]);
      expect(tenant.destroy).toHaveBeenCalledTimes(1);
      expect(system.destroy).toHaveBeenCalled();
      expect(command.exit).not.toHaveBeenCalled();
    },
  );

  it('revokes nothing of a company it could not read, and reports it', async () => {
    const { command, system } = setup(new Error('connection lost'));
    await command.run();

    expect(revokes(system.statements)).toEqual([]);
    expect(command.log).toHaveBeenCalledWith(
      expect.stringContaining('connection lost'),
    );
    expect(command.exit).toHaveBeenCalledWith(
      expect.stringContaining('1 tenant(s) failed'),
    );
  });

  it('prunes expired invitations of every company', async () => {
    const { command, system } = setup([]);
    await command.run();

    const last = system.statements[system.statements.length - 1];
    expect(last.sql).toBe(
      'delete from `USER_INVITES` where `CREATED_AT` < DATE_SUB(NOW(), INTERVAL 24 HOUR)',
    );
  });
});
