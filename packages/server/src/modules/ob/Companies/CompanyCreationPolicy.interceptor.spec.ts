import { lastValueFrom, of } from 'rxjs';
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

function build(setup: Setup = {}) {
  const user = setup.user === undefined ? { verified: true } : setup.user;
  const owned = (setup.owned ?? []).map((tenant) => ({ tenant }));
  const userQuery = { findById: jest.fn(async () => user) };
  const systemUserModel: any = { query: jest.fn(() => userQuery) };
  const where = jest.fn();
  const tenantsQuery: any = {
    where: where.mockImplementation(() => tenantsQuery),
    withGraphFetched: jest.fn(async () => owned),
  };
  const userTenantModel: any = { query: jest.fn(() => tenantsQuery) };
  const buildQueue = {
    getJobs: jest.fn(async () => {
      if (setup.queueFails) throw new Error('redis down');
      return (setup.queued ?? []).map((data) => ({ data }));
    }),
  };
  const cls: any = { get: jest.fn(() => 7) };
  const interceptor = new CompanyCreationPolicyInterceptor(
    cls,
    systemUserModel,
    userTenantModel,
    buildQueue,
  );
  const handler = { handle: jest.fn(() => of({ ok: true })) };
  return { interceptor, handler, systemUserModel, where, buildQueue };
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

  it('still decides from the tenant rows when the queue cannot be read', async () => {
    await expect(
      run({ owned: builtCompanies(1), queueFails: true }),
    ).resolves.toBeTruthy();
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
      const { interceptor, handler, systemUserModel, buildQueue } = build({
        owned: builtCompanies(30),
      });
      const result = await lastValueFrom(
        await interceptor.intercept(ctx(cls, handlerName, verb), handler),
      );
      expect(result).toEqual({ ok: true });
      expect(systemUserModel.query).not.toHaveBeenCalled();
      expect(buildQueue.getJobs).not.toHaveBeenCalled();
    });
  });
});
