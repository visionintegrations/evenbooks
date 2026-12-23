import { AcceptInviteUserService } from './AcceptInviteUser.service';
import { ERRORS } from '../Users.constants';
import {
  handOverLogin,
  hasEnrolledFactor,
} from '@/modules/ob/Security/loginAccess';

jest.mock('@/modules/ob/Security/loginAccess', () => ({
  handOverLogin: jest.fn(),
  hasEnrolledFactor: jest.fn(),
}));

const PROVEN = { emailProvenAt: new Date() };

describe('AcceptInviteUserService', () => {
  const factor = hasEnrolledFactor as jest.Mock;
  beforeEach(() => factor.mockReset().mockResolvedValue(false));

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
    login?: Record<string, unknown>;
  } = {}) => {
    const inviteQuery = {
      modify: jest.fn().mockReturnThis(),
      findOne: jest.fn().mockResolvedValue(foundInvite),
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
    const inviteAccounts = {
      transaction: jest.fn(async (callback) => callback(trx)),
      lockAccounts: jest.fn().mockResolvedValue([]),
      findLogin: jest.fn().mockResolvedValue(login),
      deleteInvites: jest.fn().mockResolvedValue(1),
    };

    const service = new AcceptInviteUserService(
      systemUserModel as any,
      tenantModel as any,
      userTenantModel as any,
      userInviteModel as any,
      eventEmitter as any,
      cls as any,
      {
        assertTenantNotSuspended: async () => {
          if (isSuspended) throw new Error('COMPANY_SUSPENDED');
        },
      } as any,
      inviteAccounts as any,
    );

    return {
      service,
      inviteQuery,
      systemUserQuery,
      userTenantQuery,
      eventEmitter,
      cls,
      inviteAccounts,
    };
  };

  describe('when the acceptance is not saved', () => {
    const login = { id: 10, active: true, email: invite.email, ...PROVEN };
    const lost = new Error('The connection was lost.');

    /** The company is told, and saving the rest fails after that. */
    const failToSave = (options: { told?: boolean } = {}) => {
      const built = buildService({ login });
      const undo = jest.fn().mockResolvedValue(undefined);
      built.eventEmitter.emitAsync.mockImplementation(
        async (_event: string, payload: any) => {
          if (options.told === false) throw lost;
          payload.undo = undo;
          return [];
        },
      );
      built.inviteAccounts.transaction.mockImplementationOnce(async (work) => {
        await work(trx);
        throw lost;
      });
      const join = () => built.service.joinInvite('invite-token', 10);
      return { ...built, undo, join };
    };

    it('puts the user of the company back, with the account locked', async () => {
      const { join, undo, inviteAccounts } = failToSave();
      await expect(join()).rejects.toBe(lost);

      expect(undo).toHaveBeenCalledTimes(1);
      expect(inviteAccounts.transaction).toHaveBeenCalledTimes(2);
      expect(inviteAccounts.lockAccounts).toHaveBeenLastCalledWith(
        invite.email,
        [10],
        trx,
      );
      expect(
        inviteAccounts.lockAccounts.mock.invocationCallOrder.at(-1),
      ).toBeLessThan(undo.mock.invocationCallOrder[0]);
    });

    it('leaves them when it was saved after all', async () => {
      const { join, undo, userTenantQuery } = failToSave();
      userTenantQuery.findOne
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ id: 1 });
      await expect(join()).rejects.toBe(lost);
      expect(undo).not.toHaveBeenCalled();
    });

    it('does nothing when the company was not changed', async () => {
      const { join, undo, inviteAccounts } = failToSave({ told: false });
      await expect(join()).rejects.toBe(lost);
      expect(undo).not.toHaveBeenCalled();
      expect(inviteAccounts.transaction).toHaveBeenCalledTimes(1);
    });

    it('reports the first failure when putting back fails too', async () => {
      const { join, undo } = failToSave();
      undo.mockRejectedValue(new Error('still no connection'));
      await expect(join()).rejects.toBe(lost);
    });
  });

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
        acceptMode: 'new_account',
      });
    });

    it.each([
      ['join', { email: invite.email, ...PROVEN }],
      ['set_password', { email: 'Invitee@Example.com' }],
      // The invitation was mailed to another mailbox than the login has.
      ['confirm_email', { email: 'changed@example.com' }],
      ['confirm_email', { email: 'invit\u00e9e@example.com' }],
    ])('says %s for an account like %j', async (acceptMode, login) => {
      const { service } = buildService({ login: { id: 10, ...login } });

      await expect(service.checkInvite('invite-token')).resolves.toMatchObject({
        requiresSignin: true,
        acceptMode,
      });
    });

    it('asks for an administrator when an unproven login has a factor', async () => {
      factor.mockResolvedValue(true);
      const modeOf = async (login: Record<string, unknown>) =>
        (await buildService({ login }).service.checkInvite('invite-token'))
          .acceptMode;

      expect(await modeOf({ id: 10, email: invite.email })).toBe(
        'contact_admin',
      );
      expect(await modeOf({ id: 10, email: invite.email, ...PROVEN })).toBe(
        'join',
      );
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

  describe('claimInvite', () => {
    const unproven = { id: 10, active: true, email: invite.email };
    const claimed = { ...unproven, ...PROVEN };
    const handOver = handOverLogin as jest.Mock;
    beforeEach(() => handOver.mockReset().mockResolvedValue(claimed));

    it('sets the password as the only way in, then adds the member', async () => {
      const { service, userTenantQuery, eventEmitter } = buildService({
        login: unproven,
      });

      await expect(
        service.claimInvite('invite-token', 'StrongPassword123!'),
      ).resolves.toEqual({ organizationId: 'org-1' });

      const [login, access, usedTrx] = handOver.mock.calls[0];
      expect(login).toBe(unproven);
      expect(access.googleId).toBeNull();
      expect(access.password).toMatch(/^\$2/);
      expect(usedTrx).toBe(trx);
      expect(userTenantQuery.insert).toHaveBeenCalledTimes(1);
      expect(eventEmitter.emitAsync).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ user: claimed }),
      );
    });

    it.each([
      ['no account', undefined, ERRORS.INVITE_TOKEN_INVALID],
      ['a confirmed email', claimed, ERRORS.INVITE_SIGNIN_REQUIRED],
      [
        'another email by now',
        { ...unproven, email: 'changed@example.com' },
        ERRORS.INVITE_SIGNIN_REQUIRED,
      ],
      [
        'a closed account',
        { ...unproven, active: false },
        ERRORS.INVITE_ACCOUNT_INACTIVE,
      ],
    ])('refuses %s', async (_name, login, errorType) => {
      const { service, userTenantQuery } = buildService({ login });

      await expect(
        service.claimInvite('invite-token', 'StrongPassword123!'),
      ).rejects.toMatchObject({ errorType });
      expect(handOver).not.toHaveBeenCalled();
      expect(userTenantQuery.insert).not.toHaveBeenCalled();
    });

    it('refuses a login with a second factor, also one added meanwhile', async () => {
      factor.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      const { service, userTenantQuery } = buildService({ login: unproven });

      await expect(
        service.claimInvite('invite-token', 'StrongPassword123!'),
      ).rejects.toMatchObject({ errorType: ERRORS.INVITE_ADMIN_REQUIRED });
      expect(factor).toHaveBeenLastCalledWith(10, trx);
      expect(handOver).not.toHaveBeenCalled();
      expect(userTenantQuery.insert).not.toHaveBeenCalled();
    });

    it('refuses a member, and an email confirmed while it waited', async () => {
      const member = buildService({ login: unproven });
      member.userTenantQuery.findOne.mockResolvedValue({ id: 1 });
      await expect(
        member.service.claimInvite('invite-token', 'StrongPassword123!'),
      ).rejects.toMatchObject({ errorType: ERRORS.INVITE_ALREADY_MEMBER });

      const late = buildService({ login: unproven });
      late.inviteAccounts.findLogin
        .mockResolvedValueOnce(unproven)
        .mockResolvedValueOnce(claimed);
      await expect(
        late.service.claimInvite('invite-token', 'StrongPassword123!'),
      ).rejects.toMatchObject({ errorType: ERRORS.INVITE_SIGNIN_REQUIRED });
      expect(handOver).not.toHaveBeenCalled();
    });

    it('does not let an unproven account join by signing in', async () => {
      const { service, userTenantQuery } = buildService({ login: unproven });

      await expect(
        service.joinInvite('invite-token', 10),
      ).rejects.toMatchObject({
        errorType: ERRORS.INVITE_PASSWORD_REQUIRED,
      });
      expect(userTenantQuery.insert).not.toHaveBeenCalled();
    });
  });

  describe('acceptInvite', () => {
    const inviteUserDTO = {
      firstName: 'John',
      lastName: 'Doe',
      password: 'StrongPassword123!',
    };

    it('locks the accounts, reads the invite again and links the user to the tenant', async () => {
      const {
        service,
        inviteQuery,
        inviteAccounts,
        userTenantQuery,
        eventEmitter,
      } = buildService();

      await service.acceptInvite('invite-token', inviteUserDTO);

      expect(inviteAccounts.lockAccounts).toHaveBeenCalledWith(
        invite.email,
        [10],
        trx,
      );
      const [locked] = inviteAccounts.lockAccounts.mock.invocationCallOrder;
      const reads = inviteQuery.findOne.mock.invocationCallOrder;
      expect(reads[reads.length - 1]).toBeGreaterThan(locked);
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
        login: { id: 10, active: true },
      });

      await expect(
        service.acceptInvite('invite-token', inviteUserDTO),
      ).rejects.toMatchObject({ errorType: ERRORS.INVITE_SIGNIN_REQUIRED });
      expect(systemUserQuery.updateAndFetchById).not.toHaveBeenCalled();
      expect(userTenantQuery.insert).not.toHaveBeenCalled();
    });

    it('lets only the invited account join, and leaves it unchanged', async () => {
      const { service, systemUserQuery, userTenantQuery } = buildService({
        login: { id: 10, active: true, ...PROVEN },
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

    it('follows an invite that was moved to another account meanwhile', async () => {
      const { service, inviteQuery, inviteAccounts, systemUserQuery } =
        buildService();
      inviteQuery.findOne
        .mockResolvedValueOnce(invite)
        .mockResolvedValueOnce(invite)
        .mockResolvedValue({ ...invite, userId: 11 });

      await service.acceptInvite('invite-token', inviteUserDTO);

      expect(
        inviteAccounts.lockAccounts.mock.calls.map(([, ids]) => ids),
      ).toEqual([[10], [11]]);
      expect(systemUserQuery.updateAndFetchById).toHaveBeenCalledWith(
        11,
        expect.anything(),
      );
    });

    it('refuses an invite that is gone once it is used up', async () => {
      const { service, inviteAccounts, userTenantQuery } = buildService();
      inviteAccounts.deleteInvites.mockResolvedValue(0);

      await expect(
        service.acceptInvite('invite-token', inviteUserDTO),
      ).rejects.toMatchObject({ errorType: ERRORS.INVITE_TOKEN_INVALID });
      expect(userTenantQuery.insert).not.toHaveBeenCalled();
    });

    it('refuses an account that is not active any more', async () => {
      const { service, userTenantQuery } = buildService({
        login: { id: 10, active: false },
      });

      await expect(
        service.joinInvite('invite-token', 10),
      ).rejects.toMatchObject({
        errorType: ERRORS.INVITE_ACCOUNT_INACTIVE,
        httpStatus: 403,
      });
      expect(userTenantQuery.insert).not.toHaveBeenCalled();
    });

    it('fails inside the transaction when the company refuses them', async () => {
      const { service, inviteAccounts, eventEmitter } = buildService();
      eventEmitter.emitAsync.mockRejectedValue(new Error('refused'));

      await expect(
        service.acceptInvite('invite-token', inviteUserDTO),
      ).rejects.toThrow('refused');
      await expect(
        inviteAccounts.transaction.mock.results[0].value,
      ).rejects.toThrow('refused');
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
    const { service, inviteAccounts, userTenantQuery, eventEmitter } =
      buildService({ isSuspended: true });

    await expect(
      service.acceptInvite('invite-token', { password: 'x' } as any),
    ).rejects.toThrow('COMPANY_SUSPENDED');
    await expect(service.checkInvite('invite-token')).rejects.toThrow(
      'COMPANY_SUSPENDED',
    );
    expect(inviteAccounts.deleteInvites).not.toHaveBeenCalled();
    expect(userTenantQuery.insert).not.toHaveBeenCalled();
    expect(eventEmitter.emitAsync).not.toHaveBeenCalled();
  });
});
