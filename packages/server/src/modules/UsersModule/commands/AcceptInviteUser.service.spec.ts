import { AcceptInviteUserService } from './AcceptInviteUser.service';
import { ERRORS } from '../Users.constants';

describe('AcceptInviteUserService', () => {
  const trx = {} as any;
  const invite = {
    id: 1,
    token: 'invite-token',
    email: 'invitee@example.com',
    userId: 10,
    tenantId: 20,
    createdAt: new Date(),
  };
  const tenant = {
    id: 20,
    organizationId: 'org-1',
    metadata: { name: 'Acme' },
  } as any;

  const buildService = ({
    foundInvite = invite,
    foundTenant = tenant,
    systemUser = { id: 10 },
    isSuspended = false,
    login,
  }: {
    foundInvite?: typeof invite | null;
    foundTenant?: typeof tenant | null;
    systemUser?: { id: number } | null;
    isSuspended?: boolean;
    login?: { id: number };
  } = {}) => {
    const inviteQuery = {
      modify: jest.fn().mockReturnThis(),
      forUpdate: jest.fn().mockReturnThis(),
      findOne: jest.fn().mockResolvedValue(foundInvite),
      where: jest.fn().mockReturnThis(),
      delete: jest.fn().mockResolvedValue(1),
    };
    const systemUserQuery = {
      updateAndFetchById: jest.fn().mockResolvedValue(systemUser),
    };
    const userTenantQuery = {
      insert: jest.fn().mockResolvedValue({}),
      findOne: jest.fn().mockResolvedValue(undefined),
    };
    const tenantQuery = {
      findById: jest.fn().mockImplementation(() => {
        // `checkInvite` chains `.withGraphFetched()` on the result while
        // `acceptInvite` awaits `findById()` directly.
        const result = Promise.resolve(foundTenant) as any;
        result.withGraphFetched = jest.fn().mockResolvedValue(foundTenant);
        return result;
      }),
    };
    const userInviteModel = {
      query: jest.fn().mockReturnValue(inviteQuery),
    };
    const systemUserModel = {
      query: jest.fn().mockReturnValue(systemUserQuery),
    };
    const tenantModel = {
      query: jest.fn().mockReturnValue(tenantQuery),
    };
    const userTenantModel = {
      query: jest.fn().mockReturnValue(userTenantQuery),
    };
    const eventEmitter = {
      emitAsync: jest.fn().mockResolvedValue([]),
    };
    const cls = { set: jest.fn() };
    const systemKnex = {
      transaction: jest.fn(async (callback) => callback(trx)),
    };

    const service = new AcceptInviteUserService(
      systemUserModel as any,
      tenantModel as any,
      userTenantModel as any,
      userInviteModel as any,
      eventEmitter as any,
      cls as any,
      systemKnex as any,
      {
        assertTenantNotSuspended: async () => {
          if (isSuspended) throw new Error('COMPANY_SUSPENDED');
        },
      } as any,
      { findLogin: jest.fn().mockResolvedValue(login) } as any,
    );

    return {
      service,
      inviteQuery,
      systemUserQuery,
      userTenantQuery,
      eventEmitter,
      cls,
      systemKnex,
    };
  };

  describe('checkInvite', () => {
    it('returns the invite details while the invite is valid', async () => {
      const { service } = buildService();

      const result = await service.checkInvite('invite-token');

      expect(result).toEqual({
        inviteToken: {
          email: invite.email,
          token: invite.token,
          createdAt: invite.createdAt,
        },
        orgName: 'Acme',
        requiresSignin: false,
      });
    });

    it('rejects when the invite token is missing or expired', async () => {
      const { service } = buildService({ foundInvite: null });

      await expect(service.checkInvite('invite-token')).rejects.toMatchObject({
        errorType: ERRORS.INVITE_TOKEN_INVALID,
      });
    });

    it('rejects when the tenant no longer exists', async () => {
      const { service } = buildService({ foundTenant: null });

      await expect(service.checkInvite('invite-token')).rejects.toMatchObject({
        errorType: ERRORS.INVITE_TOKEN_INVALID,
      });
    });
  });

  describe('acceptInvite', () => {
    const inviteUserDTO = {
      firstName: 'John',
      lastName: 'Doe',
      password: 'StrongPassword123!',
    };

    it('locks the invite row and links the user to the tenant', async () => {
      const { service, inviteQuery, userTenantQuery, eventEmitter } =
        buildService();

      await service.acceptInvite('invite-token', inviteUserDTO);

      expect(inviteQuery.forUpdate).toHaveBeenCalledTimes(1);
      expect(userTenantQuery.insert).toHaveBeenCalledWith({
        userId: 10,
        tenantId: 20,
        role: 'member',
      });
      expect(eventEmitter.emitAsync).toHaveBeenCalledTimes(1);
    });

    it('still accepts an invitation when sign-up is turned off (SIGNUP_DISABLED=true)', async () => {
      // Invitations never go through the sign-up restriction check (AuthSignupService.validateSignupRestrictions);
      // this pins that: the invite service has no sign-up config and the invitee is linked to the inviting tenant.
      const previous = process.env.SIGNUP_DISABLED;
      process.env.SIGNUP_DISABLED = 'true';
      try {
        const { service, userTenantQuery } = buildService();
        await expect(
          service.acceptInvite('invite-token', inviteUserDTO),
        ).resolves.toBeUndefined();
        expect(userTenantQuery.insert).toHaveBeenCalledWith({
          userId: 10,
          tenantId: 20,
          role: 'member',
        });
      } finally {
        if (previous === undefined) delete process.env.SIGNUP_DISABLED;
        else process.env.SIGNUP_DISABLED = previous;
      }
    });

    it('never sets a password on an account that exists', async () => {
      const { service, systemUserQuery, userTenantQuery } = buildService({
        login: { id: 10 },
      });

      await expect(
        service.acceptInvite('invite-token', inviteUserDTO),
      ).rejects.toMatchObject({ errorType: ERRORS.INVITE_SIGNIN_REQUIRED });
      expect(systemUserQuery.updateAndFetchById).not.toHaveBeenCalled();
      expect(userTenantQuery.insert).not.toHaveBeenCalled();
    });

    it('lets only the invited account join, and leaves it unchanged', async () => {
      const { service, systemUserQuery, userTenantQuery } = buildService({
        login: { id: 10 },
      });

      await expect(
        service.joinInvite('invite-token', 11),
      ).rejects.toMatchObject({
        errorType: ERRORS.INVITE_OTHER_ACCOUNT,
        httpStatus: 403,
      });
      expect(userTenantQuery.insert).not.toHaveBeenCalled();

      await expect(service.joinInvite('invite-token', 10)).resolves.toEqual({
        organizationId: 'org-1',
      });
      expect(userTenantQuery.insert).toHaveBeenCalledTimes(1);
      expect(systemUserQuery.updateAndFetchById).not.toHaveBeenCalled();
    });

    it('rejects when the system user no longer exists', async () => {
      const { service, userTenantQuery } = buildService({ systemUser: null });

      await expect(
        service.acceptInvite('invite-token', inviteUserDTO),
      ).rejects.toMatchObject({
        errorType: ERRORS.INVITE_TOKEN_INVALID,
      });
      expect(userTenantQuery.insert).not.toHaveBeenCalled();
    });
  });

  it('refuses an invite to a suspended company and keeps it', async () => {
    const { service, inviteQuery, userTenantQuery, eventEmitter } =
      buildService({ isSuspended: true });

    await expect(
      service.acceptInvite('invite-token', { password: 'x' } as any),
    ).rejects.toThrow('COMPANY_SUSPENDED');
    await expect(service.checkInvite('invite-token')).rejects.toThrow(
      'COMPANY_SUSPENDED',
    );
    expect(inviteQuery.delete).not.toHaveBeenCalled();
    expect(userTenantQuery.insert).not.toHaveBeenCalled();
    expect(eventEmitter.emitAsync).not.toHaveBeenCalled();
  });
});
