import { UnauthorizedException } from '@nestjs/common';
import { events } from '@/common/events/events';
import { MemberAccessService } from '@/modules/ob/MemberAccess/MemberAccess.service';
import { AuthSigninService } from './AuthSignin.service';
import { ERRORS, JWT_ISSUER, JWT_AUDIENCE } from '../Auth.constants';
import { InvalidEmailPasswordException } from '../exceptions/InvalidEmailPassword.exception';
import { UserInactiveException } from '../exceptions/UserInactive.exception';
import { UserNotFoundException } from '../exceptions/UserNotFound.exception';

describe('AuthSigninService', () => {
  const userId = 42;
  const user = { id: userId, email: 'owner@corp.com', active: true } as any;

  const createService = (
    foundUser: any = user,
    memberships: any[] = [],
    suspendedIds: number[] = [],
    inactiveIds: number[] = [],
    unreadableIds: number[] = [],
  ) => {
    // Unreadable companies fail each on their own, as they do for real.
    const memberAccess = new MemberAccessService(
      {} as any,
      {} as any,
      {} as any,
    );
    jest.spyOn((memberAccess as any).logger, 'error').mockImplementation();
    jest
      .spyOn(memberAccess, 'isInactive')
      .mockImplementation(async (_userId, { id }) => {
        if (unreadableIds.includes(id)) throw new Error('no database');
        return inactiveIds.includes(id);
      });
    const findOne = jest.fn(() => ({
      modify: jest.fn().mockReturnThis(),
      throwIfNotFound: async () => {
        if (!foundUser) {
          throw new Error('User not found');
        }
        return foundUser;
      },
    }));
    const forShare = jest.fn(async () => foundUser);
    const query = jest.fn(() => ({ findOne, findById: () => ({ forShare }) }));
    const systemUserModel = { query } as any;
    const clsService = { set: jest.fn() } as any;
    const jwtService = {
      sign: jest.fn().mockReturnValue('signed-token'),
    } as any;
    const eventEmitter = {
      emitAsync: jest.fn().mockResolvedValue([]),
    } as any;
    const membershipQuery: any = {
      where: () => membershipQuery,
      withGraphFetched: () => membershipQuery,
      orderBy: async () => memberships,
    };
    const service = new AuthSigninService(
      systemUserModel,
      {} as any,
      { query: () => membershipQuery } as any,
      jwtService,
      clsService,
      eventEmitter,
      { findSuspendedIds: async () => new Set(suspendedIds) } as any,
      memberAccess,
    );
    return { service, findOne, clsService, jwtService, eventEmitter };
  };

  describe('resolveSigninTenant', () => {
    const member = (id: number, isActive = true) => ({
      tenant: { id, isActive },
    });
    const all = [member(1), member(2), member(3)];

    it.each([
      ['the default company', all, [], { defaultTenantId: 3, tenantId: 2 }, 3],
      ['then the first company', all, [], { tenantId: 2 }, 2],
      ['then any company', all, [], {}, 1],
      [
        'no inactive company',
        [member(1, false), member(2)],
        [],
        { defaultTenantId: 1 },
        2,
      ],
      ['no company of others', all, [], { defaultTenantId: 9 }, 1],
      [
        'the next one when the default is suspended',
        all,
        [3],
        { defaultTenantId: 3, tenantId: 2 },
        2,
      ],
      ['one that is not suspended', all, [1, 2], { tenantId: 2 }, 3],
      [
        'the usual one when all are suspended',
        all,
        [1, 2, 3],
        { tenantId: 2 },
        2,
      ],
      ['the only one, suspended', [member(1)], [1], {}, 1],
      ['none', [member(1, false)], [], {}, undefined],
    ])('picks %s', async (_name, memberships, suspended, fields, expected) => {
      const { service } = createService(user, memberships, suspended);
      const tenant = await service.resolveSigninTenant({ ...user, ...fields });
      expect(tenant?.id).toBe(expected);
    });

    it('passes over a company that deactivated the user', async () => {
      const { service } = createService(user, all, [2], [1]);
      const tenant = await service.resolveSigninTenant({
        ...user,
        tenantId: 1,
      });
      expect(tenant?.id).toBe(3);
    });

    it.each([
      ['passes over one that cannot be read', [], [1], 2],
      ['nor takes it for one that lets the user in', [2], [1], 3],
      ['picks the usual one when none can be read', [], [1, 2, 3], 1],
    ])('%s', async (_name, inactive, unreadable, expected) => {
      const { service } = createService(user, all, [], inactive, unreadable);
      const tenant = await service.resolveSigninTenant({
        ...user,
        tenantId: 1,
      });
      expect(tenant?.id).toBe(expected);
    });

    it.each(['password', 'google', 'two_factor', 'mfa', 'passkey'] as const)(
      'signs in by %s when a company cannot be read',
      async (method) => {
        const { service } = createService(user, all, [], [], [1]);
        await expect(
          service.issueSigninResponse({ ...user, tenantId: 1 }, false, method),
        ).resolves.toMatchObject({ tenantId: 2 });
      },
    );
  });

  describe('signin', () => {
    it.each([true, 1])(
      'accepts a valid password when active is %s',
      async (active) => {
        const account = {
          ...user,
          active,
          password: 'stored-hash',
          checkPassword: jest.fn().mockResolvedValue(true),
        };
        const { service } = createService(account);

        await expect(service.signin(account.email, 'password')).resolves.toBe(
          account,
        );
      },
    );

    it.each([false, 0])(
      'rejects a valid password when active is %s',
      async (active) => {
        const { service } = createService({
          ...user,
          active,
          password: 'stored-hash',
          checkPassword: jest.fn().mockResolvedValue(true),
        });

        await expect(
          service.signin(user.email, 'password'),
        ).rejects.toMatchObject({
          response: { code: ERRORS.USER_INACTIVE },
        });
      },
    );

    it('rejects an invalid password without disclosing account inactivity', async () => {
      const { service } = createService({
        ...user,
        active: false,
        password: 'stored-hash',
        checkPassword: jest.fn().mockResolvedValue(false),
      });

      await expect(service.signin(user.email, 'invalid')).rejects.toThrow(
        InvalidEmailPasswordException,
      );
    });
  });

  describe('verifyPayload', () => {
    it('resolves the user by the id carried in sub, not by email', async () => {
      const { service, findOne, clsService } = createService();
      const payload = {
        sub: String(userId),
        iss: JWT_ISSUER,
        aud: JWT_AUDIENCE,
        iat: 1,
        exp: 2,
      };

      await service.verifyPayload(payload);

      expect(findOne).toHaveBeenCalledWith({ id: userId });
      expect(findOne).not.toHaveBeenCalledWith(
        expect.objectContaining({ email: expect.anything() }),
      );
      expect(clsService.set).toHaveBeenCalledWith('userId', userId);
    });

    it('rejects an existing session for an inactive account', async () => {
      const { service, clsService } = createService({ ...user, active: 0 });

      await expect(
        service.verifyPayload({
          sub: String(userId),
          iss: JWT_ISSUER,
          aud: JWT_AUDIENCE,
          iat: 1,
          exp: 2,
        }),
      ).rejects.toThrow(UserInactiveException);
      expect(clsService.set).not.toHaveBeenCalled();
    });

    it('rejects a token issued before tokens_valid_after (Evenbooks M8a)', async () => {
      const { service, clsService } = createService({
        ...user,
        tokensValidAfter: new Date(10_000),
      });
      const payload = {
        sub: String(userId),
        iss: JWT_ISSUER,
        aud: JWT_AUDIENCE,
        exp: 99,
      };

      await expect(
        service.verifyPayload({ ...payload, iat: 9 }),
      ).rejects.toMatchObject({ response: { code: 'SESSION_REVOKED' } });
      expect(clsService.set).not.toHaveBeenCalled();
      await expect(
        service.verifyPayload({ ...payload, iat: 10 }),
      ).resolves.toBeTruthy();
    });

    it('throws when the user does not exist', async () => {
      const { service } = createService(null);
      const payload = {
        sub: '999',
        iss: JWT_ISSUER,
        aud: JWT_AUDIENCE,
        iat: 1,
        exp: 2,
      };

      await expect(service.verifyPayload(payload)).rejects.toThrow(
        UserNotFoundException,
      );
    });

    it('never resolves identity from a token without the expected issuer/audience', async () => {
      const { service, findOne } = createService();
      const claims: Array<Partial<{ iss: string; aud: string }>> = [
        { iss: 'attacker', aud: JWT_AUDIENCE },
        { iss: JWT_ISSUER, aud: 'attacker' },
        {},
      ];

      for (const partial of claims) {
        await expect(
          service.verifyPayload({ sub: String(userId), ...partial } as any),
        ).rejects.toThrow(UnauthorizedException);
      }
      expect(findOne).not.toHaveBeenCalled();
    });
  });

  describe('issueToken', () => {
    it('embeds the user id as sub with issuer/audience claims', async () => {
      const { service, jwtService } = createService();

      await service.issueToken(user);

      expect(jwtService.sign).toHaveBeenCalledWith(
        { sub: String(userId), iat_ms: expect.any(Number) },
        {
          expiresIn: '1d',
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        },
      );
    });

    it('extends the lifetime when rememberMe is set', async () => {
      const { service, jwtService } = createService();

      await service.issueToken(user, true);

      expect(jwtService.sign).toHaveBeenCalledWith(
        { sub: String(userId), iat_ms: expect.any(Number) },
        expect.objectContaining({ expiresIn: '30d' }),
      );
    });
  });

  describe('issueSigninResponse', () => {
    it('denies token issuance when the account becomes inactive before completing sign-in', async () => {
      const { service, eventEmitter, jwtService } = createService();

      await expect(
        service.issueSigninResponse({ ...user, active: 0 }, false, 'mfa'),
      ).rejects.toThrow(UserInactiveException);
      expect(eventEmitter.emitAsync).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('gives no token when the access was reset after the credentials', async () => {
      const { service, eventEmitter, jwtService } = createService({
        ...user,
        tokensValidAfter: new Date(),
      });
      jest
        .spyOn(service, 'resolveSigninTenant')
        .mockResolvedValue({ id: 7 } as any);

      await expect(service.issueSigninResponse(user)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(eventEmitter.emitAsync).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('emits the sign-in event with the resolved tenant and method', async () => {
      const { service, eventEmitter } = createService();
      const tenant = { id: 7, organizationId: 'org-7' } as any;

      jest.spyOn(service, 'resolveSigninTenant').mockResolvedValue(tenant);

      const response = await service.issueSigninResponse(user, true, 'google');

      expect(response).toEqual({
        accessToken: 'signed-token',
        organizationId: 'org-7',
        tenantId: 7,
        userId,
      });
      expect(eventEmitter.emitAsync).toHaveBeenCalledWith(events.auth.signIn, {
        user,
        tenant,
        method: 'google',
      });
    });
  });
});
