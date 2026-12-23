import { UserInactiveException } from '@/modules/Auth/exceptions/UserInactive.exception';
import { recheckLogin } from './checkedLogin';
import { isTokenRevoked, SessionRevokedException } from './tokenRevocation';

describe('recheckLogin', () => {
  const reset = new Date('2026-12-22T10:00:00.123Z');
  const build = (current: unknown) => {
    const forShare = jest.fn(async () => current);
    const model: any = { query: () => ({ findById: () => ({ forShare }) }) };
    return { model, forShare };
  };

  it('reads the login locked and dates the token before that', async () => {
    const { model, forShare } = build({ id: 7, active: true });
    const before = Date.now();
    const issuedAt = await recheckLogin(model, { id: 7 });

    expect(forShare).toHaveBeenCalled();
    expect(issuedAt).toBeGreaterThanOrEqual(before - 1);
    // A reset in the very same millisecond ends it.
    expect(isTokenRevoked(undefined, new Date(issuedAt + 1), issuedAt)).toBe(
      true,
    );
  });

  it('accepts the same reset time, as a date or as text', async () => {
    const { model } = build({ id: 7, active: 1, tokensValidAfter: reset });
    const checked = { id: 7, tokensValidAfter: reset.toISOString() as any };

    await expect(recheckLogin(model, checked)).resolves.toBeGreaterThan(0);
  });

  it.each([
    ['reset for the first time', { active: 1, tokensValidAfter: reset }, null],
    [
      'reset again',
      { active: 1, tokensValidAfter: new Date(+reset + 1) },
      reset,
    ],
    ['gone', undefined, null],
  ])(
    'refuses a login that was %s',
    async (_name, current, tokensValidAfter) => {
      await expect(
        recheckLogin(build(current).model, { id: 7, tokensValidAfter }),
      ).rejects.toThrow(SessionRevokedException);
    },
  );

  it('refuses a closed login', async () => {
    await expect(
      recheckLogin(build({ id: 7, active: 0 }).model, { id: 7 }),
    ).rejects.toThrow(UserInactiveException);
  });

  it('gives a valid token right after the own change of the login', async () => {
    const own = new Date();
    const { model } = build({ id: 7, active: 1, tokensValidAfter: own });
    const issuedAt = await recheckLogin(model, {
      id: 7,
      tokensValidAfter: own,
    });

    expect(isTokenRevoked(undefined, own, issuedAt)).toBe(false);
  });
});
