import {
  invalidatePendingChallenges,
  isChallengeRevoked,
  isTokenRevoked,
  revocationTime,
} from './tokenRevocation';
import {
  companiesBlockingReset,
  outranks,
} from './AdminTwoFactorReset.service';
import { encryptionKeyVerdict } from './EncryptionKeyCheck.service';
import { buildUrlWithFragment } from './redirectFragment';
import { serializeDetail } from './AuthEvents.service';

describe('session revocation', () => {
  it('keeps the revocation time to the millisecond', () => {
    expect(revocationTime(1_700_000_000_987).getTime()).toBe(1_700_000_000_987);
  });

  it('compares tokens with a millisecond issue time exactly, within the same second', () => {
    const at = new Date(1_700_000_010_500);
    // Issued earlier in the same second as the revocation: refused.
    expect(isTokenRevoked(1_700_000_010, at, 1_700_000_010_499)).toBe(true);
    // Issued at or after the revocation (the fresh token): kept.
    expect(isTokenRevoked(1_700_000_010, at, 1_700_000_010_500)).toBe(false);
    expect(isTokenRevoked(1_700_000_010, at, 1_700_000_010_501)).toBe(false);
  });

  it('falls back to whole seconds for tokens without a millisecond issue time', () => {
    const at = new Date(1_700_000_010_500);
    expect(isTokenRevoked(1_700_000_009, at)).toBe(true);
    expect(isTokenRevoked(1_700_000_010, at)).toBe(false);
  });

  it('keeps tokens when nothing was revoked', () => {
    expect(isTokenRevoked(1_700_000_000, null)).toBe(false);
    expect(isTokenRevoked(1_700_000_000, undefined)).toBe(false);
  });

  it('refuses a token issued before the revocation second', () => {
    const at = new Date(1_700_000_010_000);
    expect(isTokenRevoked(1_700_000_009, at)).toBe(true);
    expect(isTokenRevoked(1_700_000_010, at)).toBe(false);
    expect(isTokenRevoked(1_700_000_011, at)).toBe(false);
  });

  it('refuses a token without iat once a revocation exists', () => {
    expect(isTokenRevoked(undefined, new Date())).toBe(true);
  });

  it('accepts the revocation time as a string from the database', () => {
    expect(isTokenRevoked(1, '2026-12-14T10:00:00.000Z')).toBe(true);
  });
});

describe('pending sign-in challenges after a revocation', () => {
  const at = new Date(1_700_000_010_500);

  it('refuses a challenge issued in an earlier second than the revocation', () => {
    expect(isChallengeRevoked(new Date(1_700_000_009_000), at)).toBe(true);
    expect(isChallengeRevoked('2023-11-14T22:13:29.000Z', at)).toBe(true);
  });

  it('keeps a challenge issued in the revocation second or later', () => {
    // Stored in whole seconds: a challenge from later in that second reads
    // as the start of it, so the same second must pass (the revocation path
    // already ended any challenge it found).
    expect(isChallengeRevoked(new Date(1_700_000_010_000), at)).toBe(false);
    expect(isChallengeRevoked(new Date(1_700_000_011_000), at)).toBe(false);
  });

  it('keeps every challenge when nothing was revoked', () => {
    expect(isChallengeRevoked(new Date(1_700_000_000_000), null)).toBe(false);
  });

  it('refuses a challenge without an issue time once a revocation exists', () => {
    expect(isChallengeRevoked(null, at)).toBe(true);
  });

  it("expires only the user's unconsumed, unexpired challenges", async () => {
    const calls: unknown[][] = [];
    const chain: any = {
      patch: (...args: unknown[]) => (calls.push(['patch', ...args]), chain),
      where: (...args: unknown[]) => (calls.push(['where', ...args]), chain),
      whereNull: (...args: unknown[]) => (
        calls.push(['whereNull', ...args]), chain
      ),
      then: (resolve: (v: number) => void) => resolve(1),
    };
    const trx = {};
    const model = { query: jest.fn(() => chain) };

    await invalidatePendingChallenges(7, at, trx, model);

    expect(model.query).toHaveBeenCalledWith(trx);
    expect(calls).toEqual([
      ['patch', { expiresAt: new Date(at.getTime() - 1000) }],
      ['where', 'userId', 7],
      ['whereNull', 'consumedAt'],
      ['where', 'expiresAt', '>', at],
    ]);
  });
});

describe('admin reset rule (decision Q1)', () => {
  it('allows a member of the current company only', () => {
    expect(companiesBlockingReset([5], 5, [])).toEqual([]);
  });

  it('allows other companies the admin owns', () => {
    expect(companiesBlockingReset([5, 7], 5, [7])).toEqual([]);
  });

  it('blocks a company the admin does not own', () => {
    expect(companiesBlockingReset([5, 7, 9], 5, [7])).toEqual([9]);
  });
});

describe('admin reset role rule', () => {
  it('refuses a member resetting the owner', () => {
    expect(outranks('owner', 'member')).toBe(true);
  });
  it('allows the owner or a peer member', () => {
    expect(outranks('member', 'owner')).toBe(false);
    expect(outranks('member', 'member')).toBe(false);
  });
});

describe('encryption key requirement (decision Q7)', () => {
  const base = {
    nodeEnv: 'production',
    hasKey: false,
    required: true,
    hasTwoFactorRows: true,
  };

  it('refuses production with two-step data and no key', () => {
    expect(encryptionKeyVerdict(base)).toBe('refuse');
  });

  it('is fine with a key', () => {
    expect(encryptionKeyVerdict({ ...base, hasKey: true })).toBe('ok');
  });

  it('only warns without two-step data, outside production, or when turned off', () => {
    expect(encryptionKeyVerdict({ ...base, hasTwoFactorRows: false })).toBe(
      'warn',
    );
    expect(encryptionKeyVerdict({ ...base, nodeEnv: 'development' })).toBe(
      'warn',
    );
    expect(encryptionKeyVerdict({ ...base, required: false })).toBe('warn');
  });
});

describe('buildUrlWithFragment', () => {
  it('puts the values in the fragment, not the query', () => {
    const url = buildUrlWithFragment('https://app.example.com/cb?x=1', {
      token: 'abc',
      empty: '',
    });
    expect(url).toBe('https://app.example.com/cb?x=1#token=abc');
  });

  it('keeps relative URLs relative', () => {
    expect(buildUrlWithFragment('/auth/cb', { a: 1 })).toBe('/auth/cb#a=1');
  });
});

describe('auth event detail', () => {
  it('stays valid JSON when a value is long', () => {
    const text = serializeDetail({ reason: 'x'.repeat(1000), mfa: true });
    expect(JSON.parse(text).reason).toHaveLength(100);
    expect(JSON.parse(text).mfa).toBe(true);
  });
});
