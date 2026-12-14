import { apiKeyRefusal, isApiKeyCreatedBeforeRevocation } from './apiKeyAccess';

describe('isApiKeyCreatedBeforeRevocation', () => {
  const revokedAt = new Date('2026-12-14T10:00:10.800Z');

  it('accepts any key when the sessions were never ended', () => {
    expect(isApiKeyCreatedBeforeRevocation(new Date(), null)).toBe(false);
    expect(isApiKeyCreatedBeforeRevocation(new Date(), undefined)).toBe(false);
  });

  it('refuses a key created earlier', () => {
    expect(
      isApiKeyCreatedBeforeRevocation('2026-12-14T09:59:00.000Z', revokedAt),
    ).toBe(true);
  });

  it('refuses a key stored in the revocation second', () => {
    expect(
      isApiKeyCreatedBeforeRevocation('2026-12-14T10:00:10.000Z', revokedAt),
    ).toBe(true);
  });

  it('refuses a key stored in the next second (the database may round up)', () => {
    expect(
      isApiKeyCreatedBeforeRevocation('2026-12-14T10:00:11.000Z', revokedAt),
    ).toBe(true);
  });

  it('accepts a key created after that', () => {
    expect(
      isApiKeyCreatedBeforeRevocation('2026-12-14T10:00:12.000Z', revokedAt),
    ).toBe(false);
  });

  it('refuses a key without a creation time once sessions were ended', () => {
    expect(isApiKeyCreatedBeforeRevocation(null, revokedAt)).toBe(true);
  });

  it('ignores an unreadable revocation time', () => {
    expect(isApiKeyCreatedBeforeRevocation(new Date(), 'not a date')).toBe(
      false,
    );
  });
});

describe('apiKeyRefusal', () => {
  const created = new Date('2026-12-14T10:00:00.000Z');

  it('accepts the key of an active member', () => {
    expect(apiKeyRefusal({ active: true }, true, created)).toBeNull();
    expect(
      apiKeyRefusal(
        { active: 1, tokensValidAfter: '2026-12-01T00:00:00.000Z' },
        true,
        created,
      ),
    ).toBeNull();
  });

  it('refuses when the user is gone', () => {
    expect(apiKeyRefusal(null, true, created)).toBe('USER_NOT_FOUND');
  });

  it('refuses the key of an inactive user', () => {
    expect(apiKeyRefusal({ active: false }, true, created)).toBe(
      'USER_INACTIVE',
    );
    expect(apiKeyRefusal({ active: 0 }, true, created)).toBe('USER_INACTIVE');
  });

  it('refuses the key of a user who left the company', () => {
    expect(apiKeyRefusal({ active: true }, false, created)).toBe(
      'NOT_A_MEMBER',
    );
  });

  it('refuses a key created before the sessions were ended', () => {
    expect(
      apiKeyRefusal(
        { active: true, tokensValidAfter: '2026-12-14T11:00:00.000Z' },
        true,
        created,
      ),
    ).toBe('SESSIONS_ENDED');
  });
});
