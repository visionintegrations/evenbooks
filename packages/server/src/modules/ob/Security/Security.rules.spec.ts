import { isTokenRevoked, revocationTime } from './tokenRevocation';
import {
  companiesBlockingReset,
  outranks,
} from './AdminTwoFactorReset.service';
import { encryptionKeyVerdict } from './EncryptionKeyCheck.service';
import { buildUrlWithFragment } from './redirectFragment';

describe('session revocation', () => {
  it('floors the revocation time to the second', () => {
    expect(revocationTime(1_700_000_000_987).getTime()).toBe(1_700_000_000_000);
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
