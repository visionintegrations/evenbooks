import { apiKeyRefusal, revokeUserApiKeys } from './apiKeyAccess';

describe('apiKeyRefusal', () => {
  it('accepts the key of an active member', () => {
    expect(apiKeyRefusal({ active: true }, true)).toBeNull();
    expect(apiKeyRefusal({ active: 1 }, true)).toBeNull();
  });

  it('refuses when the user is gone', () => {
    expect(apiKeyRefusal(null, true)).toBe('USER_NOT_FOUND');
    expect(apiKeyRefusal(undefined, true)).toBe('USER_NOT_FOUND');
  });

  it('refuses the key of an inactive user', () => {
    expect(apiKeyRefusal({ active: false }, true)).toBe('USER_INACTIVE');
    expect(apiKeyRefusal({ active: 0 }, true)).toBe('USER_INACTIVE');
  });

  it('refuses the key of a user who left the company', () => {
    expect(apiKeyRefusal({ active: true }, false)).toBe('NOT_A_MEMBER');
  });
});

describe('revokeUserApiKeys', () => {
  it("revokes only the user's keys that are still active, in the transaction", async () => {
    const whereNull = jest.fn(async () => 2);
    const where = jest.fn(() => ({ whereNull }));
    const patch = jest.fn(() => ({ where }));
    const query = jest.fn(() => ({ patch }));
    const trx = { id: 'trx' };
    const at = new Date('2026-12-14T10:00:00.000Z');

    await revokeUserApiKeys({ query }, 7, trx, at);

    expect(query).toHaveBeenCalledWith(trx);
    expect(patch).toHaveBeenCalledWith({ revokedAt: at });
    expect(where).toHaveBeenCalledWith('userId', 7);
    expect(whereNull).toHaveBeenCalledWith('revokedAt');
  });
});
