import { UnauthorizedException } from '@nestjs/common';
import { AuthGoogleSigninService } from './AuthGoogleSignin.service';
import { AuthSignupService } from './AuthSignup.service';
import { onlyPendingInvites } from '@/modules/ob/PendingInvites/pendingInvites';
import {
  handOverLogin,
  hasEnrolledFactor,
} from '@/modules/ob/Security/loginAccess';

jest.mock('@/modules/ob/Security/loginAccess', () => ({
  handOverLogin: jest.fn(),
  hasEnrolledFactor: jest.fn(),
}));

describe('AuthGoogleSigninService', () => {
  const profile = {
    id: 'google-123',
    emails: [{ value: 'User@Example.com', verified: true }],
    name: { givenName: 'Jane', familyName: 'Doe' },
  } as any;

  const handOver = handOverLogin as jest.Mock;
  const factor = hasEnrolledFactor as jest.Mock;
  beforeEach(() => {
    handOver.mockReset();
    factor.mockReset().mockResolvedValue(false);
  });
  const proven = {
    id: 2,
    active: true,
    email: 'user@example.com',
    emailProvenAt: new Date(),
  };

  const createService = ({
    linkedUser,
    existingUser,
    updatedUser,
    createdUser,
    pendingUser,
    lockedUser = existingUser,
  }: {
    linkedUser?: any;
    existingUser?: any;
    updatedUser?: any;
    createdUser?: any;
    pendingUser?: any;
    /** The existing login as it is once it is locked. */
    lockedUser?: any;
  }) => {
    const findOne = jest.fn().mockImplementation((where: any) => {
      const found = 'googleId' in where ? linkedUser : existingUser;
      // Only the lookup of an unaccepted invitation uses `onlyPendingInvites`.
      return Object.assign(Promise.resolve(found), {
        modify: (modifier: unknown) =>
          Promise.resolve(
            modifier === onlyPendingInvites ? pendingUser : found,
          ),
      });
    });
    const patchAndFetchById = jest
      .fn()
      .mockImplementation(() => Promise.resolve(updatedUser));
    const clearLink = jest.fn();
    const patch = jest.fn((values: any) => ({
      where: (where: any) => ({
        modify: async (modifier: unknown) => clearLink(values, where, modifier),
      }),
    }));
    const forUpdate = jest.fn(async () =>
      [lockedUser, pendingUser].filter(Boolean),
    );
    const orderBy = jest.fn(() => ({ forUpdate }));
    const whereIn = jest.fn(() => ({ orderBy }));
    const trx = {};
    const query = jest.fn((_trx?: unknown) => ({
      findOne,
      patchAndFetchById,
      patch,
      whereIn,
    }));
    const systemUserModel = {
      query,
      transaction: jest.fn((work: any) => work(trx)),
    } as any;
    const signUpWithGoogle = jest
      .fn()
      .mockImplementation(() => Promise.resolve(createdUser));
    const authSignupService = {
      signUpWithGoogle,
    } as unknown as AuthSignupService;

    const service = new AuthGoogleSigninService(
      systemUserModel,
      authSignupService,
    );
    return {
      service,
      findOne,
      patchAndFetchById,
      signUpWithGoogle,
      clearLink,
      whereIn,
      orderBy,
      query,
      trx,
    };
  };

  it('returns the account already linked to the Google id', async () => {
    const user = { id: 1, active: true, googleId: profile.id };
    const { service, findOne, signUpWithGoogle } = createService({
      linkedUser: user,
    });

    await expect(service.validateGoogleProfile(profile)).resolves.toBe(user);
    expect(findOne).toHaveBeenCalledWith({ googleId: profile.id });
    expect(signUpWithGoogle).not.toHaveBeenCalled();
  });

  it.each([
    ['linked', { linkedUser: { id: 3, active: true, googleId: 'google-123' } }],
    ['unlinked', {}],
  ])('refuses an unaccepted invitation, %s', async (_name, found) => {
    const { service, patchAndFetchById, signUpWithGoogle } = createService({
      ...found,
      pendingUser: { id: 3 },
    });

    await expect(service.validateGoogleProfile(profile)).rejects.toMatchObject({
      response: { errors: [{ type: 'INVITATION_PENDING' }] },
    });
    expect(patchAndFetchById).not.toHaveBeenCalled();
    expect(signUpWithGoogle).not.toHaveBeenCalled();
  });

  it('moves the Google id from an unaccepted invitation to the account', async () => {
    const existingUser = proven;
    const updatedUser = { ...existingUser, googleId: profile.id };
    const {
      service,
      patchAndFetchById,
      clearLink,
      whereIn,
      orderBy,
      query,
      trx,
    } = createService({
      linkedUser: { id: 3, active: true, googleId: profile.id },
      pendingUser: { id: 3 },
      existingUser,
      updatedUser,
    });

    await expect(service.validateGoogleProfile(profile)).resolves.toBe(
      updatedUser,
    );
    expect(clearLink).toHaveBeenCalledWith(
      { googleId: null },
      { googleId: profile.id },
      onlyPendingInvites,
    );
    expect(patchAndFetchById).toHaveBeenCalledWith(
      2,
      expect.objectContaining({ googleId: profile.id }),
    );
    // The Google id is unique: cleared first, and both or neither are saved.
    expect(clearLink.mock.invocationCallOrder[0]).toBeLessThan(
      patchAndFetchById.mock.invocationCallOrder[0],
    );
    expect(query.mock.calls.slice(-3)).toEqual([[trx], [trx], [trx]]);
    // Both are locked first, in the order of their ids.
    expect(whereIn).toHaveBeenCalledWith('id', [2, 3]);
    expect(orderBy).toHaveBeenCalledWith('id');
  });

  it.each([
    ['suspended', { active: false }],
    ['linked to another Google id', { active: true, googleId: 'google-9' }],
  ])('keeps the link when the account is %s', async (_name, account) => {
    const { service, patchAndFetchById, clearLink } = createService({
      linkedUser: { id: 3, active: true, googleId: profile.id },
      pendingUser: { id: 3 },
      existingUser: { ...proven, ...account },
    });

    await expect(service.validateGoogleProfile(profile)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(clearLink).not.toHaveBeenCalled();
    expect(patchAndFetchById).not.toHaveBeenCalled();
  });

  it('links the Google id to an existing account with the same email', async () => {
    const existingUser = proven;
    const updatedUser = { ...existingUser, googleId: profile.id };
    const { service, patchAndFetchById, signUpWithGoogle } = createService({
      existingUser,
      updatedUser,
    });

    await expect(service.validateGoogleProfile(profile)).resolves.toBe(
      updatedUser,
    );
    expect(patchAndFetchById).toHaveBeenCalledWith(2, {
      googleId: profile.id,
      verified: true,
      verifyToken: '',
    });
    expect(signUpWithGoogle).not.toHaveBeenCalled();
  });

  it('hands an unproven login over to its Google account', async () => {
    const existingUser = { ...proven, emailProvenAt: null, password: 'x' };
    const handedOver = { ...proven, googleId: profile.id };
    handOver.mockResolvedValue(handedOver);
    const { service, patchAndFetchById, trx } = createService({ existingUser });

    await expect(service.validateGoogleProfile(profile)).resolves.toBe(
      handedOver,
    );
    expect(handOver).toHaveBeenCalledWith(
      existingUser,
      { password: null, googleId: profile.id },
      trx,
    );
    expect(patchAndFetchById).not.toHaveBeenCalled();
  });

  it('refuses an unproven login with a second factor', async () => {
    factor.mockResolvedValue(true);
    const { service, patchAndFetchById, clearLink, trx } = createService({
      existingUser: { ...proven, emailProvenAt: null },
      linkedUser: { id: 3, active: true, googleId: profile.id },
      pendingUser: { id: 3 },
    });

    await expect(service.validateGoogleProfile(profile)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(factor).toHaveBeenCalledWith(2, trx);
    expect(handOver).not.toHaveBeenCalled();
    expect(patchAndFetchById).not.toHaveBeenCalled();
    expect(clearLink).not.toHaveBeenCalled();
  });

  it.each([
    ['gone', null],
    ['closed', { ...proven, active: false }],
    ['under another email', { ...proven, email: 'other@example.com' }],
    ['linked elsewhere', { ...proven, googleId: 'google-9' }],
  ])('refuses a login that is %s once locked', async (_name, lockedUser) => {
    const { service, patchAndFetchById } = createService({
      existingUser: proven,
      lockedUser,
    });

    await expect(service.validateGoogleProfile(profile)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(handOver).not.toHaveBeenCalled();
    expect(patchAndFetchById).not.toHaveBeenCalled();
  });

  it('does not link a login whose email only looks the same', async () => {
    const { service, patchAndFetchById, signUpWithGoogle } = createService({
      existingUser: { ...proven, email: 'us\u00e9r@example.com' },
    });

    await service.validateGoogleProfile(profile);
    expect(patchAndFetchById).not.toHaveBeenCalled();
    expect(signUpWithGoogle).toHaveBeenCalled();
  });

  it('creates a new account through the signup service', async () => {
    const createdUser = { id: 3, active: true };
    const { service, signUpWithGoogle } = createService({ createdUser });

    await expect(service.validateGoogleProfile(profile)).resolves.toBe(
      createdUser,
    );
    expect(signUpWithGoogle).toHaveBeenCalledWith({
      googleId: profile.id,
      email: 'user@example.com',
      firstName: 'Jane',
      lastName: 'Doe',
    });
  });

  it('rejects profiles without a verified email address', async () => {
    const { service, findOne } = createService({});

    await expect(
      service.validateGoogleProfile({
        ...profile,
        emails: [{ value: 'user@example.com', verified: false }],
      }),
    ).rejects.toThrow(UnauthorizedException);
    expect(findOne).not.toHaveBeenCalled();
  });

  it.each([false, 0])(
    'rejects inactive accounts (active = %s)',
    async (active) => {
      const { service } = createService({
        linkedUser: { id: 4, active, googleId: profile.id },
      });

      await expect(service.validateGoogleProfile(profile)).rejects.toThrow(
        UnauthorizedException,
      );
    },
  );
});
