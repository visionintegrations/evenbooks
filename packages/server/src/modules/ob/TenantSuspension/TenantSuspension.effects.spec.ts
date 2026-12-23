import { UnauthorizedException } from '@nestjs/common';
import { AuthSocketAuthorizationService } from '@/modules/Auth/commands/AuthSocketAuthorization.service';
import { DeleteWorkspaceJobService } from '@/modules/EE/Workspaces/commands/DeleteWorkspaceJob.service';
import { InactivateWorkspaceService } from '@/modules/EE/Workspaces/commands/InactivateWorkspace.service';
import { GetWorkspacesService } from '@/modules/EE/Workspaces/queries/GetWorkspaces.service';
import { SocketGateway } from '@/modules/Socket/Socket.gateway';

/** What a suspension does outside the guard. Company 1 is suspended. */
const suspensions = {
  findSuspendedIds: async (ids: number[]) =>
    new Set(ids.filter((id) => id === 1)),
  assertTenantNotSuspended: jest.fn(async (id: number, _trx?: unknown) => {
    if (id === 1) throw new Error('COMPANY_SUSPENDED');
  }),
} as any;

describe('the company in the path', () => {
  const trx = {};
  const build = (id: number, role = 'owner', deactivated = false) => {
    const memberAccess = {
      assertActive: async () => {
        if (deactivated) throw new Error('MEMBER_INACTIVE');
      },
    } as any;
    const patch = jest.fn(async () => 1);
    const tenants = {
      query: () => ({
        findOne: async () => ({ id }),
        findById: () => ({ patch }),
        select: () => ({ findById: () => ({ forUpdate: async () => ({}) }) }),
      }),
      transaction: (run: any) => run(trx),
    } as any;
    const membership: any = Promise.resolve({ role });
    membership.withGraphFetched = () => membership;
    const members = { query: () => ({ findOne: () => membership }) } as any;
    const queue = { add: jest.fn(async () => ({ id: 5 })) } as any;
    const emitter = { emitAsync: jest.fn() } as any;
    const workspace = new InactivateWorkspaceService(
      members,
      tenants,
      suspensions,
      memberAccess,
    );
    const deletion = new DeleteWorkspaceJobService(
      members,
      tenants,
      queue,
      emitter,
      suspensions,
      { assertNoPaidSubscription: async () => {} } as any,
      { getDatabaseName: () => 'db' } as any,
      memberAccess,
    );
    const actions = {
      inactivate: () => workspace.inactivateWorkspace(9, 'org'),
      activate: () => workspace.activateWorkspace(9, 'org'),
      delete: () => deletion.initiateDelete(9, 'org'),
    };
    return { actions, patch, queue, emitter };
  };
  const ACTIONS = ['inactivate', 'activate', 'delete'] as const;

  it.each(ACTIONS)('refuses to %s a suspended company', async (action) => {
    const { actions, patch, queue, emitter } = build(1);
    await expect(actions[action]()).rejects.toThrow('COMPANY_SUSPENDED');
    expect(patch).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(emitter.emitAsync).not.toHaveBeenCalled();
  });

  it.each(ACTIONS)(
    'refuses to %s one that deactivated them',
    async (action) => {
      const { actions, patch, queue, emitter } = build(2, 'owner', true);
      await expect(actions[action]()).rejects.toThrow('MEMBER_INACTIVE');
      expect(patch).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
      expect(emitter.emitAsync).not.toHaveBeenCalled();
    },
  );

  it.each(ACTIONS)('can %s another company', async (action) => {
    const { actions, patch } = build(2);
    await actions[action]();
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('checks it on the connection that holds the lock', async () => {
    suspensions.assertTenantNotSuspended.mockClear();
    await build(2).actions.delete();
    const calls = suspensions.assertTenantNotSuspended.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1][1]).toBe(trx);
  });

  it.each(ACTIONS)('tells only the owner, on %s', async (action) => {
    const { actions } = build(1, 'member');
    await expect(actions[action]()).rejects.toMatchObject({
      errorType: expect.stringMatching(/OWNER/),
    });
  });
});

describe('the list of companies', () => {
  it('reads nothing of a company that is closed to the user', async () => {
    const rows = [1, 2, 3, 4].map((id) => ({
      tenantId: id,
      role: 'owner',
      tenant: {
        id,
        organizationId: `org-${id}`,
        isReady: true,
        isActive: true,
        metadata: { name: `Company ${id}`, logoKey: `logo-${id}` },
      },
    }));
    const members: any = {
      query: () => members,
      where: () => members,
      withGraphFetched: async () => rows,
    };
    const users: any = {
      query: () => users,
      select: () => users,
      where: () => users,
      first: async () => undefined,
    };
    const financials = { getTotals: jest.fn(async () => new Map()) };
    const service = new GetWorkspacesService(
      members,
      users,
      {} as any,
      {} as any,
      financials as any,
      suspensions,
      // Company 3 deactivated them, and 4 can't be read.
      {
        readAccess: async (_id: number, companies: any[]) => {
          expect(companies.map(({ id }) => id)).toEqual([2, 3, 4]);
          return { active: new Set([2]), inactive: new Set([3]) };
        },
      } as any,
    );
    const presign = jest
      .spyOn(service as any, 'getPresignedUrl')
      .mockResolvedValue('https://example.com/logo');

    const list = await service.getWorkspaces(9);
    expect(
      list.map((row) => [
        row.organizationId,
        row.isSuspended,
        row.isAccessDeactivated,
      ]),
    ).toEqual([
      ['org-1', true, false],
      ['org-2', false, false],
      ['org-3', false, true],
      ['org-4', false, false],
    ]);
    expect(presign.mock.calls).toEqual([['logo-2']]);
    expect(financials.getTotals.mock.calls).toEqual([[['org-2']]]);
  });
});

describe('live dashboards', () => {
  const authorize = (tenantId: number, inactive = false) => {
    const members: any = {
      query: () => members,
      joinRelated: () => members,
      withGraphJoined: () => members,
      findOne: async () => ({ tenantId, tenant: { isActive: true } }),
    };
    return new AuthSocketAuthorizationService(
      { verifyAsync: async () => ({ sub: '9', exp: 100, iat: 1 }) } as any,
      members,
      { isRequiredForTenant: async () => false } as any,
      {} as any,
      { query: () => ({ findById: async () => ({ id: 9 }) }) } as any,
      suspensions,
      { isInactive: async () => inactive } as any,
    ).authorize('token', 'org');
  };

  it('cannot connect to a suspended company', async () => {
    await expect(authorize(1)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(authorize(2)).resolves.toMatchObject({ tenantId: 2 });
  });

  it('cannot connect to a company that deactivated the user', async () => {
    await expect(authorize(2, true)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('are dropped when the company is suspended', () => {
    const disconnectSockets = jest.fn();
    const gateway = new SocketGateway({} as any);
    gateway.server = { in: jest.fn(() => ({ disconnectSockets })) } as any;

    gateway.disconnectTenant({ tenantId: 1 });
    expect(gateway.server.in).toHaveBeenCalledWith('tenant:1');
    expect(disconnectSockets).toHaveBeenCalledWith(true);
  });
});
