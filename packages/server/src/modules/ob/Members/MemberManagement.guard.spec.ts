import { HttpStatus } from '@nestjs/common';
import { MemberManagementGuard } from './MemberManagement.guard';

/**
 * The guard needs the current company to apply the owner rules. When it
 * can't be resolved, a guarded action is refused (fail closed).
 */
function makeGuard(opts: { organizationId?: string; tenant?: unknown }) {
  const cls = {
    get: (key: string) =>
      key === 'userId'
        ? 7
        : key === 'organizationId'
          ? opts.organizationId
          : undefined,
  };
  const admin = {
    systemUserId: 7,
    role: { slug: 'admin', permissions: [] },
  };
  // The actor edits their own tenant user (id 3, role 1).
  const self = { id: 3, systemUserId: 7, roleId: 1, email: 'me@example.com' };
  let row: unknown = admin;
  const tenantUserQuery = {
    findOne: () => ((row = admin), tenantUserQuery),
    findById: () => ((row = self), tenantUserQuery),
    withGraphFetched: () => Promise.resolve(row),
  };
  const tenantUserModel = () => ({ query: () => tenantUserQuery });
  const roleModel = () => ({ query: () => ({ findById: async () => null }) });
  const userTenantModel = {
    query: () => ({ findOne: async () => ({ role: 'owner' }) }),
  };
  const tenantModel = {
    query: () => ({ findOne: async () => opts.tenant }),
  };
  return new MemberManagementGuard(
    cls as any,
    tenantUserModel as any,
    roleModel as any,
    userTenantModel as any,
    tenantModel as any,
  );
}

function context(
  method: string,
  handler: string,
  controller = 'UsersController',
  body: Record<string, unknown> = {},
) {
  const request = { method, params: { id: '3' }, body };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getClass: () => ({ name: controller }),
    getHandler: () => ({ name: handler }),
  } as any;
}

describe('MemberManagementGuard', () => {
  it('refuses a guarded action when the company is unknown', async () => {
    for (const opts of [{}, { organizationId: 'org-x', tenant: undefined }]) {
      const guard = makeGuard(opts);
      await expect(
        guard.canActivate(
          context('POST', 'sendInvite', 'UsersInviteController'),
        ),
      ).rejects.toMatchObject({
        errorType: 'MEMBERS_COMPANY_UNKNOWN',
        httpStatus: HttpStatus.FORBIDDEN,
      });
    }
  });

  it('still lets reads through without a company', async () => {
    const guard = makeGuard({});
    await expect(guard.canActivate(context('GET', 'listUsers'))).resolves.toBe(
      true,
    );
  });

  it('refuses changing your own role when role_id is in the body', async () => {
    const guard = makeGuard({ organizationId: 'org-x', tenant: { id: 1 } });
    await expect(
      guard.canActivate(
        context('PUT', 'editUser', 'UsersController', { role_id: 2 }),
      ),
    ).rejects.toMatchObject({
      errorType: 'CANNOT_AUTHORIZED_USER_MUTATE_ROLE',
      httpStatus: HttpStatus.BAD_REQUEST,
    });
  });

  it('lets you save your own user when role_id is unchanged', async () => {
    const guard = makeGuard({ organizationId: 'org-x', tenant: { id: 1 } });
    await expect(
      guard.canActivate(
        context('PUT', 'editUser', 'UsersController', { role_id: 1 }),
      ),
    ).resolves.toBe(true);
  });
});
