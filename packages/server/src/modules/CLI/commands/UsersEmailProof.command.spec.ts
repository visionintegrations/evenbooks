import Knex from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { UsersEmailProofCommand } from './UsersEmailProof.command';

interface Statement {
  sql: string;
  bindings: unknown[];
}

const LOGIN = {
  ID: 1,
  EMAIL: 'ann@example.com',
  ACTIVE: 1,
  EMAIL_PROVEN_AT: null as Date | null,
  PASSWORD: 'hash-of-password',
  VERIFY_TOKEN: 'secret-token',
};

describe('UsersEmailProofCommand', () => {
  /** A real query builder whose statements are answered here, not by a server. */
  const setup = ({
    logins = [LOGIN] as Array<Partial<typeof LOGIN>>,
    pending = [] as Array<Partial<typeof LOGIN>>,
    companies = [] as object[],
    apps = [] as object[],
    passkeys = [] as object[],
  } = {}) => {
    const knex = Knex({
      client: 'mysql2',
      ...knexSnakeCaseMappers({ upperCase: true }),
    });
    const statements: Statement[] = [];
    const answer = (sql: string) => {
      if (/^(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) return { affectedRows: 0 };
      if (sql.startsWith('update')) return { affectedRows: 1 };
      if (sql.includes('from `USERS_TWO_FACTOR`')) return apps;
      if (sql.includes('from `USERS_WEBAUTHN_CREDENTIALS`')) return passkeys;
      if (/from `USER_TENANTS` (left|inner) join/.test(sql)) return companies;
      if (/ not \(/.test(sql)) return logins;
      return pending;
    };
    Object.assign(knex.client, {
      acquireConnection: async () => ({}),
      releaseConnection: async () => undefined,
      destroy: jest.fn().mockResolvedValue(undefined),
      _query: async (_connection: unknown, query: any) => {
        statements.push({ sql: query.sql, bindings: query.bindings ?? [] });
        query.response = [answer(query.sql), []];
        return query;
      },
    });
    const command: any = new UsersEmailProofCommand({} as any);
    const lines: string[] = [];
    command.initSystemKnex = () => knex;
    command.log = jest.fn((line: string) => lines.push(line));
    command.success = jest.fn((line: string) => lines.push(line));
    command.exit = jest.fn((line: unknown) => lines.push(String(line)));
    return {
      command,
      output: () => lines.join('\n'),
      updates: () => statements.filter(({ sql }) => sql.startsWith('update')),
    };
  };

  it('lists the logins without a proof, and changes nothing', async () => {
    const { command, output, updates } = setup({
      logins: [LOGIN, { ID: 2, EMAIL: 'bob@example.com', ACTIVE: 0 }],
      companies: [
        { USER_ID: 1, ROLE: 'owner', NAME: 'Acme', ORGANIZATION_ID: 'org-a' },
        { USER_ID: 1, ROLE: 'member', NAME: null, ORGANIZATION_ID: 'org-b' },
      ],
      apps: [{ USER_ID: 1 }],
      passkeys: [{ USER_ID: 1 }, { USER_ID: 1 }],
    });
    await command.run([], {});

    expect(output()).toContain(
      '1 | ann@example.com | active | Acme (owner), org-b (member) | two-step, passkey',
    );
    expect(output()).toContain(
      '2 | bob@example.com | inactive | no company | no second factor',
    );
    expect(updates()).toEqual([]);
    expect(command.exit).not.toHaveBeenCalled();
  });

  it('only counts the invitations nobody accepted', async () => {
    const { command, output } = setup({
      logins: [],
      pending: [{ ID: 9, EMAIL: 'invited@example.com' }],
    });
    await command.run([], {});

    expect(output()).not.toContain('invited@example.com');
    expect(output()).toContain('1 pending invitation(s) left out');
  });

  it('never prints a password hash, a token or terminal codes', async () => {
    const { command, output } = setup({
      companies: [
        { USER_ID: 1, ROLE: 'owner', NAME: 'A\u001b[2J\nB\u202e', ID: 7 },
      ],
    });
    await command.run([], {});
    await command.run([], { email: [LOGIN.EMAIL] });

    expect(output()).not.toMatch(/hash-of|secret-token|\u001b|\u202e/);
    expect(output()).toContain('A[2JB (owner)');
  });

  it('only shows what it would do without --apply', async () => {
    const { command, output, updates } = setup();
    await command.run([], { email: ['ann@example.com'] });

    expect(output()).toContain('ann@example.com');
    expect(command.success).toHaveBeenCalledWith(
      'Dry run: 1 login(s) would be marked as proven. Add --apply to save.',
    );
    expect(updates()).toEqual([]);
  });

  it('marks the chosen login with --apply', async () => {
    const { command, updates } = setup();
    // Letters may be typed in either case.
    await command.run([], { email: [' Ann@Example.com'], apply: true });

    expect(updates()).toHaveLength(1);
    expect(updates()[0].sql).toContain('`EMAIL_PROVEN_AT` = ?');
    expect(updates()[0].sql).toContain('where `USERS`.`ID` = ?');
    expect(updates()[0].bindings).toContain(1);
    expect(command.success).toHaveBeenCalledWith(
      '1 login(s) marked as proven.',
    );
  });

  it('changes nothing about a login that has the proof', async () => {
    const { command, output, updates } = setup({
      logins: [{ ...LOGIN, EMAIL_PROVEN_AT: new Date() }],
    });
    await command.run([], { email: ['ann@example.com'], apply: true });

    expect(output()).toContain('ann@example.com: already proven');
    expect(updates()).toEqual([]);
    expect(command.exit).not.toHaveBeenCalled();
  });

  it.each([
    ['nobody has', { logins: [] }, 'no login with this email'],
    [
      // The database compares without accents.
      'only a similar one has',
      { logins: [{ ...LOGIN, EMAIL: 'änn@example.com' }] },
      'no login with this email',
    ],
    [
      'only an invitation has',
      { logins: [], pending: [LOGIN] },
      'only a pending invitation',
    ],
    [
      'two logins have',
      { logins: [LOGIN, { ...LOGIN, ID: 2 }] },
      'more than one login (ids 1, 2)',
    ],
  ])('reports an email that %s, and guesses nothing', async (_n, db, text) => {
    const { command, output, updates } = setup(db);
    await command.run([], { email: ['ann@example.com'], apply: true });

    expect(output()).toContain(`ann@example.com: ${text}`);
    expect(updates()).toEqual([]);
    expect(command.exit).toHaveBeenCalledWith(
      expect.stringContaining('1 email(s) skipped'),
    );
    expect(command.success).not.toHaveBeenCalled();
  });

  it('refuses --apply without an email', async () => {
    const { command, updates } = setup();
    await command.run([], { apply: true });

    expect(command.exit).toHaveBeenCalledWith(
      'Choose the logins with --email.',
    );
    expect(updates()).toEqual([]);
  });

  it('takes the email option more than once', () => {
    const { command } = setup();
    const first = command.parseEmail('a@example.com', undefined);
    expect(command.parseEmail('b@example.com', first)).toEqual([
      'a@example.com',
      'b@example.com',
    ]);
  });
});
