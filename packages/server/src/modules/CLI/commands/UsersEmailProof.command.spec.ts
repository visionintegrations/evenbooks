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
  GOOGLE_ID: null as string | null,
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
    keys = [] as object[],
    // What the locked login is by then.
    locked = logins[0] as Partial<typeof LOGIN> | undefined,
  } = {}) => {
    const knex = Knex({
      client: 'mysql2',
      ...knexSnakeCaseMappers({ upperCase: true }),
    });
    const statements: Statement[] = [];
    const answer = (sql: string) => {
      if (/^(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) return { affectedRows: 0 };
      if (/^SET TRANSACTION/i.test(sql)) return { affectedRows: 0 };
      if (/^(update|delete)/.test(sql)) return { affectedRows: 1 };
      if (sql.includes('from `API_KEYS`')) return keys;
      if (sql.includes('from `USERS_TWO_FACTOR`')) return apps;
      if (sql.includes('from `USERS_WEBAUTHN_CREDENTIALS`')) return passkeys;
      if (sql.endsWith('for update')) return locked ? [locked] : [];
      if (/from `USER_TENANTS` (left|inner) join/.test(sql)) return companies;
      if (/ not \(/.test(sql)) return logins;
      return pending;
    };
    Object.assign(knex.client, {
      // Also inside a transaction, which has a client of its own.
      acquireConnection: async () => ({
        query: ({ sql }: Statement, bindings: unknown[], done: any) => {
          statements.push({ sql, bindings: bindings ?? [] });
          done(null, answer(sql), []);
        },
      }),
      releaseConnection: async () => undefined,
      destroy: jest.fn().mockResolvedValue(undefined),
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
      statements,
      updates: () =>
        statements.filter(({ sql }) => /^(update|delete)/.test(sql)),
    };
  };

  it('lists the logins without a proof, and changes nothing', async () => {
    const { command, output, updates } = setup({
      logins: [
        { ...LOGIN, GOOGLE_ID: 'google-7' },
        { ID: 2, EMAIL: 'bob@example.com', ACTIVE: 0 },
      ],
      companies: [
        { USER_ID: 1, ROLE: 'owner', NAME: 'Acme', ORGANIZATION_ID: 'org-a' },
        { USER_ID: 1, ROLE: 'member', NAME: null, ORGANIZATION_ID: 'org-b' },
      ],
      apps: [{ USER_ID: 1 }],
      passkeys: [{ USER_ID: 1 }, { USER_ID: 1 }],
      keys: [{ USER_ID: 1 }, { USER_ID: 1 }],
    });
    await command.run([], {});

    expect(output()).toContain(
      '1 | ann@example.com | active | Acme (owner), org-b (member) | two-step, passkey | Google linked | 2 API key(s)',
    );
    expect(output()).toContain(
      '2 | bob@example.com | inactive | no company | no second factor | no Google link | 0 API key(s)',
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
      logins: [{ ...LOGIN, GOOGLE_ID: 'google-7' }],
      keys: [{ USER_ID: 1, KEY_HASH: 'key-hash', KEY_PREFIX: 'key-prefix' }],
      companies: [
        { USER_ID: 1, ROLE: 'owner', NAME: 'A\u001b[2J\nB\u202e', ID: 7 },
      ],
    });
    await command.run([], {});
    await command.run([], { email: [LOGIN.EMAIL] });

    expect(output()).not.toMatch(
      /hash-of|secret-token|google-7|key-hash|key-prefix|\u001b|\u202e/,
    );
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
    const { command, updates, statements } = setup();
    // Letters may be typed in either case.
    await command.run([], { email: [' Ann@Example.com'], apply: true });

    const [resets, login] = updates();
    expect(updates()).toHaveLength(2);
    expect(resets).toEqual({
      sql: 'delete from `PASSWORD_RESETS` where `EMAIL` = ?',
      bindings: ['ann@example.com'],
    });
    expect(login.sql).toContain('`EMAIL_PROVEN_AT` = ?');
    expect(login.sql).toContain('where `USERS`.`ID` = ?');
    expect(login.bindings).toContain(1);
    // The person notices nothing: same password, same sessions.
    expect(login.sql).not.toMatch(/PASSWORD|TOKENS_VALID_AFTER|GOOGLE_ID/);

    // All of it in one transaction, with the login locked first.
    const order = statements.map(({ sql }) => sql);
    const begin = order.findIndex((sql) => /^BEGIN/i.test(sql));
    const lock = order.findIndex((sql) => sql.endsWith('for update'));
    const commit = order.findIndex((sql) => /^COMMIT/i.test(sql));
    expect(begin).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(begin);
    expect(order.indexOf(resets.sql)).toBeGreaterThan(lock);
    expect(commit).toBeGreaterThan(order.indexOf(login.sql));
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

  it.each([
    ['a Google link', { logins: [{ ...LOGIN, GOOGLE_ID: 'google-7' }] }],
    ['API keys', { keys: [{ USER_ID: 1 }] }],
    [
      'two-step sign-in',
      { apps: [{ USER_ID: 1, ENABLED_AT: '2026-12-01', SECRET: 'x' }] },
    ],
    ['a passkey', { passkeys: [{ USER_ID: 1 }] }],
  ])('refuses a login with %s unless told to keep it', async (_n, db) => {
    for (const apply of [false, true]) {
      const { command, output, updates } = setup(db);
      await command.run([], { email: ['ann@example.com'], apply });

      expect(output()).toMatch(
        /ann@example.com: has (a passkey or two-step sign-in|a linked Google account|1 API key\(s\)), add --keep-access/,
      );
      expect(updates()).toEqual([]);
      expect(command.exit).toHaveBeenCalledWith(
        expect.stringContaining('1 email(s) skipped'),
      );
    }
    const { command, updates } = setup(db);
    await command.run([], {
      email: ['ann@example.com'],
      apply: true,
      keepAccess: true,
    });
    expect(updates()).toHaveLength(2);
    expect(command.exit).not.toHaveBeenCalled();
  });

  it('refuses an inactive login, also with --keep-access', async () => {
    const { command, output, updates } = setup({
      logins: [{ ...LOGIN, ACTIVE: 0 }],
    });
    await command.run([], {
      email: ['ann@example.com'],
      apply: true,
      keepAccess: true,
    });
    expect(output()).toContain('ann@example.com: the login is inactive');
    expect(updates()).toEqual([]);
  });

  it.each([
    ['another email', { ...LOGIN, EMAIL: 'new@example.com' }],
    ['the proof', { ...LOGIN, EMAIL_PROVEN_AT: new Date() }],
    ['been closed', { ...LOGIN, ACTIVE: 0 }],
    ['a Google link', { ...LOGIN, GOOGLE_ID: 'google-7' }],
  ])('saves nothing if the login has %s by then', async (_n, locked) => {
    const { command, updates } = setup({ locked });
    await command.run([], { email: ['ann@example.com'], apply: true });

    expect(updates()).toEqual([]);
    expect(command.exit).toHaveBeenCalledWith(
      expect.stringContaining('0 login(s) marked as proven. 1 email(s)'),
    );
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
