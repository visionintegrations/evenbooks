import { AuthSigninService } from '@/modules/Auth/commands/AuthSignin.service';
import { MfaMethodRegistry } from '@/modules/Auth/two-factor/methods/MfaMethodRegistry.service';
import { revokeUserTokens } from '../Security/tokenRevocation';
import { ChangePasswordService } from './ChangePassword.service';

jest.mock('@/modules/Auth/Auth.utils', () => ({
  hashPassword: jest.fn(async () => 'new-hash'),
}));
jest.mock('../Security/tokenRevocation', () => ({
  revokeUserTokens: jest.fn(async () => new Date(5)),
}));

/**
 * Review fix D: the current-password check reads the user row locked
 * (SELECT ... FOR UPDATE) inside the same transaction as the write.
 */
describe('ChangePasswordService', () => {
  const trx = { id: 'trx' };

  beforeEach(() => jest.clearAllMocks());

  const build = (
    checkPassword: (p: string) => Promise<boolean>,
    hasTwoStep = false,
  ) => {
    const calls: string[] = [];
    const user = {
      id: 7,
      email: 'u@example.com',
      password: 'old-hash',
      checkPassword: jest.fn(checkPassword),
    };
    const query = jest.fn((t?: unknown) => {
      const inTrx = t === trx;
      const builder: any = {
        findById: () => builder,
        forUpdate: () => {
          calls.push(inTrx ? 'forUpdate:trx' : 'forUpdate:none');
          return builder;
        },
        patch: async () => {
          calls.push(inTrx ? 'patch:trx' : 'patch:none');
        },
        then: (resolve: (v: unknown) => void) => {
          calls.push(inTrx ? 'read:trx' : 'read:none');
          resolve(user);
        },
      };
      return builder;
    });
    const systemUserModel: any = {
      query,
      transaction: async (fn: (t: unknown) => Promise<void>) => fn(trx),
    };
    const passwordResetModel: any = {
      query: () => ({ where: () => ({ delete: async () => undefined }) }),
    };
    const authEvents: any = {
      signinTenantId: async () => 3,
      recordInTransaction: jest.fn(async () => undefined),
    };
    const issueToken = jest.fn(async () => 'fresh-token');
    const hasAnyEnrolled = jest.fn(async () => hasTwoStep);
    const providers = new Map<unknown, unknown>([
      [AuthSigninService, { issueToken }],
      [MfaMethodRegistry, { hasAnyEnrolled }],
    ]);
    const moduleRef: any = { get: (token: unknown) => providers.get(token) };
    const service = new ChangePasswordService(
      systemUserModel,
      passwordResetModel,
      authEvents,
      moduleRef,
    );
    return { service, calls, user, authEvents, issueToken, hasAnyEnrolled };
  };

  const input = {
    userId: 7,
    currentPassword: 'old-password',
    newPassword: 'new-password-1',
    rememberMe: false,
  };

  it('checks the current password on the row locked inside the write transaction', async () => {
    const { service, calls, user, issueToken } = build(
      async (p) => p === 'old-password',
    );

    await expect(service.change(input)).resolves.toEqual({
      changed: true,
      signInRequired: false,
      token: 'fresh-token',
    });
    // For the login as the change left it: a reset since then refuses it.
    expect(issueToken).toHaveBeenCalledWith(
      { id: 7, tokensValidAfter: new Date(5) },
      false,
    );
    // The locked read happens in the transaction, before the patch.
    expect(calls.indexOf('forUpdate:trx')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('forUpdate:trx')).toBeLessThan(
      calls.indexOf('patch:trx'),
    );
    expect(calls).not.toContain('forUpdate:none');
    expect(user.checkPassword).toHaveBeenCalledWith('old-password');
  });

  it('asks for sign-in again, without a token, when two-step is on', async () => {
    const { service, calls, authEvents, issueToken, hasAnyEnrolled } = build(
      async (p) => p === 'old-password',
      true,
    );

    const result = await service.change(input);

    expect(result).toEqual({ changed: true, signInRequired: true });
    expect(result).not.toHaveProperty('token');
    expect(hasAnyEnrolled).toHaveBeenCalledWith(7, trx);
    expect(issueToken).not.toHaveBeenCalled();
    // The password is still changed, the sessions ended and the event written.
    expect(calls).toContain('patch:trx');
    expect(revokeUserTokens).toHaveBeenCalledWith(expect.anything(), 7, trx);
    expect(authEvents.recordInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'password_changed', userId: 7 }),
      trx,
    );
  });

  it('refuses a wrong current password without writing', async () => {
    const { service, calls, authEvents } = build(async () => false);

    await expect(service.change(input)).rejects.toMatchObject({
      errorType: 'CURRENT_PASSWORD_INVALID',
    });
    expect(calls).toContain('forUpdate:trx');
    expect(calls.some((c) => c.startsWith('patch'))).toBe(false);
    expect(authEvents.recordInTransaction).not.toHaveBeenCalled();
  });
});
