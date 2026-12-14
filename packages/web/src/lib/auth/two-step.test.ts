import { afterEach, describe, expect, it } from 'vitest';
import {
  challengeExpired,
  challengeFrom,
  clearChallenge,
  formatSecret,
  isCompleteCode,
  loadChallenge,
  normalizeCode,
  normalizeRecoveryCode,
  recoveryCodesText,
  saveChallenge,
  setSigninNotice,
  setupReducer,
  takeSigninNotice,
  type SetupState,
} from './two-step';

describe('two-step helpers', () => {
  afterEach(() => sessionStorage.clear());

  it('reads a verify challenge as the engine sends it (snake_case)', () => {
    const c = challengeFrom(
      {
        two_factor_required: true,
        challenge_token: 'tok',
        challenge_expires_in: 300,
        purpose: 'verify',
        available_methods: [
          { id: 'totp', kind: 'otp' },
          { id: 'recovery_code', kind: 'recovery_code' },
        ],
      },
      'a@example.com',
      1_000,
    );
    expect(c).toEqual({
      purpose: 'verify',
      token: 'tok',
      expiresAt: 301_000,
      methods: ['totp', 'recovery_code'],
      email: 'a@example.com',
    });
  });

  it('reads a setup challenge and defaults its lifetime', () => {
    const c = challengeFrom({ two_factor_setup_required: true, challenge_token: 't2' }, 'b@example.com', 0);
    expect(c?.purpose).toBe('setup');
    expect(c?.expiresAt).toBe(600_000);
  });

  it('returns null for a normal session answer', () => {
    expect(challengeFrom({ access_token: 'x', organization_id: 'o' }, 'a@example.com')).toBeNull();
  });

  it('knows when a challenge has expired', () => {
    const c = { purpose: 'verify' as const, token: 't', expiresAt: 100, methods: [], email: '' };
    expect(challengeExpired(c, 99)).toBe(false);
    expect(challengeExpired(c, 100)).toBe(true);
  });

  it('keeps the pending challenge in sessionStorage until cleared', () => {
    const c = { purpose: 'verify' as const, token: 't', expiresAt: 5, methods: ['totp'], email: 'e' };
    saveChallenge(c);
    expect(loadChallenge()).toEqual(c);
    clearChallenge();
    expect(loadChallenge()).toBeNull();
  });

  it('shows a sign-in notice once', () => {
    setSigninNotice('hello');
    expect(takeSigninNotice()).toBe('hello');
    expect(takeSigninNotice()).toBeNull();
  });

  it('cleans codes typed or pasted with spaces', () => {
    expect(normalizeCode(' 123 456 ')).toBe('123456');
    expect(normalizeCode('12a3456789')).toBe('123456');
    expect(isCompleteCode('123456')).toBe(true);
    expect(isCompleteCode('12345')).toBe(false);
    expect(normalizeRecoveryCode(' ABCD-EFGH-JKMN-PQRS ')).toBe('abcd-efgh-jkmn-pqrs');
  });

  it('groups the manual key in fours', () => {
    expect(formatSecret('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP');
    expect(formatSecret('ABCDEF')).toBe('ABCD EF');
  });

  it('writes the recovery-code file with every code', () => {
    const text = recoveryCodesText(
      ['aaaa-bbbb', 'cccc-dddd'],
      'a@example.com',
      new Date('2026-12-14T10:00:00Z'),
    );
    expect(text).toContain('Account: a@example.com');
    expect(text).toContain('Created: 2026-12-14');
    expect(text).toContain('aaaa-bbbb\ncccc-dddd');
  });
});

describe('setupReducer', () => {
  const scan: SetupState = { step: 'scan', secret: 'S', otpauthUrl: 'otpauth://x' };

  it('walks scan → codes → done', () => {
    let s: SetupState = { step: 'starting' };
    s = setupReducer(s, { type: 'started', secret: 'S', otpauthUrl: 'otpauth://x' });
    expect(s).toEqual(scan);
    s = setupReducer(s, { type: 'confirmFailed', error: 'wrong' });
    expect(s).toEqual({ ...scan, error: 'wrong' });
    s = setupReducer(s, { type: 'confirmed', codes: ['c1'] });
    expect(s).toEqual({ step: 'codes', codes: ['c1'], saved: false });
    s = setupReducer(s, { type: 'toggleSaved', saved: true });
    s = setupReducer(s, { type: 'finish' });
    expect(s).toEqual({ step: 'done' });
  });

  it('will not leave the codes step until they are saved', () => {
    const codes: SetupState = { step: 'codes', codes: ['c1'], saved: false };
    expect(setupReducer(codes, { type: 'finish' })).toBe(codes);
  });

  it('records a failed start', () => {
    expect(setupReducer({ step: 'starting' }, { type: 'startFailed', error: 'x' })).toEqual({
      step: 'failed',
      error: 'x',
    });
  });

  it('ignores a confirmation outside the scan step', () => {
    const done: SetupState = { step: 'done' };
    expect(setupReducer(done, { type: 'confirmed', codes: [] })).toBe(done);
  });
});
