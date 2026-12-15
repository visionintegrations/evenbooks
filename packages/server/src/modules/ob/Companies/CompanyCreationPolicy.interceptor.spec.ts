import { defer, lastValueFrom, of } from 'rxjs';
import { CompanyCreationPolicyInterceptor } from './CompanyCreationPolicy.interceptor';

class WorkspacesController {
  createWorkspace() {}
  listWorkspaces() {}
  buildJobStatus() {}
}
class OrganizationController {
  build() {}
}

function ctx(controller: any, handler: string, method: string): any {
  return {
    getType: () => 'http',
    getClass: () => controller,
    getHandler: () => controller.prototype[handler],
    switchToHttp: () => ({ getRequest: () => ({ method }) }),
  };
}

interface Setup {
  user?: { verified: boolean } | null;
  owned?: Array<{
    organizationId: string;
    builtAt?: string | null;
    buildJobId?: string | null;
    isDeleting?: boolean;
  }>;
  queued?: Array<{ userId: number; organizationId: string }>;
  queueFails?: boolean;
}

/**
 * A stand-in for MySQL named locks with timeout 0: GET_LOCK answers 0 while
 * the name is held, RELEASE_LOCK frees it. Records every call.
 */
interface LockOptions {
  refuse?: boolean;
  releaseFails?: boolean;
}

function fakeLockKnex(options: LockOptions = {}) {
  const calls: string[] = [];
  const held = new Set<string>();
  const connections: Array<{ id: number; destroy: jest.Mock }> = [];
  const knex = {
    client: {
      acquireConnection: jest.fn(async () => {
        const connection = { id: connections.length + 1, destroy: jest.fn() };
        connections.push(connection);
        return connection;
      }),
      releaseConnection: jest.fn(async () => undefined),
    },
    raw: (sql: string, bindings: unknown[]) => ({
      connection: async (_connection: unknown) => {
        const name = String(bindings[0]);
        if (sql.includes('GET_LOCK')) {
          calls.push(`GET_LOCK ${name}`);
          if (options.refuse || held.has(name)) return [[{ v: 0 }], []];
          held.add(name);
          return [[{ v: 1 }], []];
        }
        calls.push(`RELEASE_LOCK ${name}`);
        if (options.releaseFails) throw new Error('connection lost');
        held.delete(name);
        return [[{ v: 1 }], []];
      },
    }),
  };
  return { knex, calls, connections };
}

type OwnedTenant = NonNullable<Setup['owned']>[number];

function build(setup: Setup = {}, lockOptions: LockOptions = {}) {
  const user = setup.user === undefined ? { verified: true } : setup.user;
  // Shared and read at query time, so a create shows up for the next check.
  const owned: OwnedTenant[] = [...(setup.owned ?? [])];
  const userQuery = { findById: jest.fn(async () => user) };
  const systemUserModel: any = { query: jest.fn(() => userQuery) };
  const where = jest.fn();
  const tenantsQuery: any = {
    where: where.mockImplementation(() => tenantsQuery),
    withGraphFetched: jest.fn(async () => owned.map((tenant) => ({ tenant }))),
  };
  const userTenantModel: any = { query: jest.fn(() => tenantsQuery) };
  const buildQueue = {
    getJobs: jest.fn(async () => {
      if (setup.queueFails) throw new Error('redis down');
      return (setup.queued ?? []).map((data) => ({ data }));
    }),
  };
  const lock = fakeLockKnex(lockOptions);
  const cls: any = { get: jest.fn(() => 7) };
  const interceptor = new CompanyCreationPolicyInterceptor(
    cls,
    systemUserModel,
    userTenantModel,
    buildQueue,
    lock.knex,
  );
  const handler = { handle: jest.fn(() => of({ ok: true })) };
  return {
    interceptor,
    handler,
    systemUserModel,
    where,
    buildQueue,
    lock,
    owned,
  };
}

const create = () => ctx(WorkspacesController, 'createWorkspace', 'POST');
const builtCompanies = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    organizationId: `org-${i}`,
    builtAt: '2026-01-01 00:00:00',
    buildJobId: null,
  }));

async function run(setup: Setup, context = create()) {
  const { interceptor, handler } = build(setup);
  const result = await lastValueFrom(
    await interceptor.intercept(context, handler),
  );
  return { result, handler };
}

describe('CompanyCreationPolicyInterceptor', () => {
  const env = process.env.EVENBOOKS_MAX_COMPANIES_PER_USER;
  afterEach(() => {
    if (env === undefined) delete process.env.EVENBOOKS_MAX_COMPANIES_PER_USER;
    else process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = env;
  });

  it('lets a confirmed user under the limit create a company', async () => {
    const { result, handler } = await run({ owned: builtCompanies(1) });
    expect(result).toEqual({ ok: true });
    expect(handler.handle).toHaveBeenCalledTimes(1);
  });

  it('counts only the companies the user owns', async () => {
    const { interceptor, handler, where } = build();
    await lastValueFrom(await interceptor.intercept(create(), handler));
    expect(where).toHaveBeenCalledWith('userId', 7);
    expect(where).toHaveBeenCalledWith('role', 'owner');
  });

  it('refuses an unconfirmed email', async () => {
    await expect(run({ user: { verified: false } })).rejects.toMatchObject({
      errorType: 'EMAIL_NOT_CONFIRMED',
      httpStatus: 400,
    });
  });

  it('refuses at the default limit of 25 owned companies', async () => {
    delete process.env.EVENBOOKS_MAX_COMPANIES_PER_USER;
    await expect(run({ owned: builtCompanies(25) })).rejects.toMatchObject({
      errorType: 'COMPANY_LIMIT_REACHED',
    });
    await expect(run({ owned: builtCompanies(24) })).resolves.toBeTruthy();
  });

  it('reads the limit from EVENBOOKS_MAX_COMPANIES_PER_USER', async () => {
    process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '1';
    await expect(run({ owned: builtCompanies(1) })).rejects.toMatchObject({
      errorType: 'COMPANY_LIMIT_REACHED',
    });
    process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '0';
    await expect(run({ owned: builtCompanies(60) })).resolves.toBeTruthy();
  });

  it('does not count companies being deleted', async () => {
    process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '1';
    await expect(
      run({
        owned: [{ organizationId: 'gone', builtAt: 'x', isDeleting: true }],
      }),
    ).resolves.toBeTruthy();
  });

  it('refuses while a build has started', async () => {
    await expect(
      run({
        owned: [{ organizationId: 'a', builtAt: null, buildJobId: '12' }],
      }),
    ).rejects.toMatchObject({ errorType: 'COMPANY_BUILD_IN_PROGRESS' });
  });

  it("refuses while the user's build job is still queued", async () => {
    const owned = [{ organizationId: 'a', builtAt: null, buildJobId: null }];
    await expect(
      run({ owned, queued: [{ userId: 7, organizationId: 'a' }] }),
    ).rejects.toMatchObject({ errorType: 'COMPANY_BUILD_IN_PROGRESS' });
    // Another user's queued job does not count.
    await expect(
      run({ owned, queued: [{ userId: 8, organizationId: 'a' }] }),
    ).resolves.toBeTruthy();
  });

  it('reads the queue only when the user has a company not yet built', async () => {
    const built = build({ owned: builtCompanies(3) });
    await lastValueFrom(
      await built.interceptor.intercept(create(), built.handler),
    );
    expect(built.buildQueue.getJobs).not.toHaveBeenCalled();

    // A started build already refuses; the queue is not needed either.
    const started = build({
      owned: [{ organizationId: 'a', builtAt: null, buildJobId: '12' }],
    });
    await expect(
      started.interceptor.intercept(create(), started.handler),
    ).rejects.toMatchObject({ errorType: 'COMPANY_BUILD_IN_PROGRESS' });
    expect(started.buildQueue.getJobs).not.toHaveBeenCalled();
  });

  it("matches queued jobs only against the user's companies waiting to be built", async () => {
    const owned = [
      ...builtCompanies(1),
      { organizationId: 'gone', builtAt: null, isDeleting: true },
      { organizationId: 'a', builtAt: null, buildJobId: null },
    ];
    // The user's job for a built or deleted company does not count.
    await expect(
      run({
        owned,
        queued: [
          { userId: 7, organizationId: 'org-0' },
          { userId: 7, organizationId: 'gone' },
        ],
      }),
    ).resolves.toBeTruthy();
    await expect(
      run({ owned, queued: [{ userId: 7, organizationId: 'a' }] }),
    ).rejects.toMatchObject({ errorType: 'COMPANY_BUILD_IN_PROGRESS' });
  });

  it('discards the connection when releasing the lock fails', async () => {
    const { interceptor, handler, lock } = build({}, { releaseFails: true });
    const result = await lastValueFrom(
      await interceptor.intercept(create(), handler),
    );
    // The company was created; the lock goes with the closed connection.
    expect(result).toEqual({ ok: true });
    const [connection] = lock.connections;
    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(connection).toHaveProperty('__knex__disposed');
    // Handed back so the pool frees the slot; the pool drops it as invalid.
    expect(lock.knex.client.releaseConnection).toHaveBeenCalledWith(connection);
  });

  it('keeps the connection when the lock is released normally', async () => {
    const { interceptor, handler, lock } = build();
    await lastValueFrom(await interceptor.intercept(create(), handler));
    expect(lock.connections[0].destroy).not.toHaveBeenCalled();
    expect(lock.connections[0]).not.toHaveProperty('__knex__disposed');
  });

  it('still decides from the tenant rows when the queue cannot be read', async () => {
    await expect(
      run({
        owned: [{ organizationId: 'a', builtAt: null, buildJobId: null }],
        queueFails: true,
      }),
    ).resolves.toBeTruthy();
  });

  it('holds a per-user lock across the check and the create, and releases it', async () => {
    const { interceptor, handler, lock } = build();
    await lastValueFrom(await interceptor.intercept(create(), handler));
    expect(lock.calls).toEqual([
      'GET_LOCK evenbooks_company_create_7',
      'RELEASE_LOCK evenbooks_company_create_7',
    ]);
    expect(lock.knex.client.releaseConnection).toHaveBeenCalledTimes(1);
  });

  it('refuses an unconfirmed email before taking any connection or lock', async () => {
    const { interceptor, handler, lock } = build({ user: { verified: false } });
    await expect(
      interceptor.intercept(create(), handler),
    ).rejects.toMatchObject({ errorType: 'EMAIL_NOT_CONFIRMED' });
    expect(lock.calls).toEqual([]);
    expect(lock.knex.client.acquireConnection).not.toHaveBeenCalled();
  });

  it('releases the lock and the connection when a check under the lock refuses', async () => {
    process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '1';
    const { interceptor, handler, lock } = build({ owned: builtCompanies(1) });
    await expect(
      interceptor.intercept(create(), handler),
    ).rejects.toMatchObject({ errorType: 'COMPANY_LIMIT_REACHED' });
    expect(lock.calls).toEqual([
      'GET_LOCK evenbooks_company_create_7',
      'RELEASE_LOCK evenbooks_company_create_7',
    ]);
    expect(handler.handle).not.toHaveBeenCalled();
    expect(lock.knex.client.releaseConnection).toHaveBeenCalledTimes(1);
  });

  it('releases the lock and the connection when the create fails', async () => {
    const { interceptor, lock } = build();
    const failing = {
      handle: jest.fn(() =>
        defer(async () => {
          throw new Error('create failed');
        }),
      ),
    };
    await expect(
      (async () =>
        lastValueFrom(await interceptor.intercept(create(), failing)))(),
    ).rejects.toThrow('create failed');
    expect(lock.calls).toEqual([
      'GET_LOCK evenbooks_company_create_7',
      'RELEASE_LOCK evenbooks_company_create_7',
    ]);
    expect(lock.knex.client.releaseConnection).toHaveBeenCalledTimes(1);
  });

  it('does not wait for a busy lock: refused at once with 409', async () => {
    const { interceptor, handler, lock } = build({}, { refuse: true });
    await expect(
      interceptor.intercept(create(), handler),
    ).rejects.toMatchObject({
      errorType: 'COMPANY_CREATE_BUSY',
      httpStatus: 409,
    });
    expect(handler.handle).not.toHaveBeenCalled();
    expect(lock.calls).toEqual(['GET_LOCK evenbooks_company_create_7']);
    expect(lock.knex.client.releaseConnection).toHaveBeenCalledTimes(1);
  });

  it('two concurrent creates one below the limit: exactly one succeeds', async () => {
    process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '2';
    const { interceptor, owned } = build({ owned: builtCompanies(1) });
    let created = 0;
    // The create adds a built company after an async step, like the engine.
    const handler = {
      handle: jest.fn(() =>
        defer(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          created += 1;
          owned.push({
            organizationId: `new-${created}`,
            builtAt: '2026-12-15 00:00:00',
            buildJobId: null,
          });
          return { ok: true };
        }),
      ),
    };
    const attempt = async () =>
      lastValueFrom(await interceptor.intercept(create(), handler));
    const results = await Promise.allSettled([attempt(), attempt()]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(refused).toHaveLength(1);
    expect(['COMPANY_LIMIT_REACHED', 'COMPANY_CREATE_BUSY']).toContain(
      refused[0].reason.errorType,
    );
    expect(created).toBe(1);
  });

  describe('a user at or over the limit keeps every other route', () => {
    beforeEach(() => {
      process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '2';
    });

    it.each([
      ['list', WorkspacesController, 'listWorkspaces', 'GET'],
      ['build status', WorkspacesController, 'buildJobStatus', 'GET'],
      ['retry a build', OrganizationController, 'build', 'POST'],
    ])('%s passes through untouched', async (_name, cls, handlerName, verb) => {
      const { interceptor, handler, systemUserModel, buildQueue, lock } = build(
        {
          owned: builtCompanies(30),
        },
      );
      const result = await lastValueFrom(
        await interceptor.intercept(ctx(cls, handlerName, verb), handler),
      );
      expect(result).toEqual({ ok: true });
      expect(systemUserModel.query).not.toHaveBeenCalled();
      expect(buildQueue.getJobs).not.toHaveBeenCalled();
      expect(lock.calls).toEqual([]);
    });
  });
});
