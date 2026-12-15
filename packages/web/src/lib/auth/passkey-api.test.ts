import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSession, setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import {
  addPasskey,
  checkPasskeyName,
  completeSigninWithPasskey,
  defaultPasskeyName,
  factorChoices,
  getPasskeys,
  removePasskey,
  renamePasskey,
  signInWithPasskey,
} from './passkey-api';

vi.mock('./webauthn', async (orig) => ({
  ...(await orig<object>()),
  assertPasskey: vi.fn(async (optionsJson: string) => `assertion-for:${optionsJson}`),
  createPasskey: vi.fn(async (optionsJson: string) => `attestation-for:${optionsJson}`),
}));

const signedIn = { access_token: 'tok-new', organization_id: 'org-9', tenant_id: 3, user_id: 4 };

describe('passkey engine calls', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('passwordless sign-in: options, verify with the stringified answer, then the email from the account', async () => {
    setSession(null);
    const auth: (string | null)[] = [];
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/auth/signin/passkey/options')
        return { body: { challenge_token: 'c1', options_json: '{"o":1}' } };
      if (path === '/api/auth/signin/passkey/verify') return { body: signedIn };
      if (path === '/api/auth/account') {
        auth.push(req.headers.get('authorization'));
        return { body: { id: 4, email: 'pk@example.com' } };
      }
      return undefined;
    });
    const session = await signInWithPasskey();
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/api/auth/signin/passkey/options', { remember_me: false }],
      [
        'POST',
        '/api/auth/signin/passkey/verify',
        { challenge_token: 'c1', credential_json: 'assertion-for:{"o":1}' },
      ],
      ['GET', '/api/auth/account', undefined],
    ]);
    expect(auth).toEqual(['Bearer tok-new']);
    expect(session).toEqual({
      mode: 'api',
      token: 'tok-new',
      organizationId: 'org-9',
      tenantId: 3,
      userId: 4,
      email: 'pk@example.com',
    });
  });

  it('second step: prepare webauthn, then verify with the challenge token and the answer', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/auth/signin/mfa/prepare')
        return { body: { method: 'webauthn', ready: true, options_json: '{"p":1}' } };
      if (path === '/api/auth/signin/mfa/verify') return { body: signedIn };
      return undefined;
    });
    const session = await completeSigninWithPasskey({
      purpose: 'verify',
      token: 'ch-1',
      expiresAt: Date.now() + 60_000,
      methods: ['webauthn'],
      email: 'a@example.com',
    });
    expect(calls.map((c) => c.body)).toEqual([
      { challenge_token: 'ch-1', method: 'webauthn' },
      { challenge_token: 'ch-1', method: 'webauthn', credential_json: 'assertion-for:{"p":1}' },
    ]);
    expect(session.email).toBe('a@example.com');
    expect(session.token).toBe('tok-new');
  });

  it('lists passkeys with the account facts the dialogs need', async () => {
    stubEngine(() => ({
      body: {
        credentials: [
          { id: 7, name: 'Laptop', backed_up: true, last_used_at: null, created_at: '2026-12-01T00:00:00Z' },
        ],
        recovery_codes_remaining: 10,
        has_password: true,
        totp_enabled: false,
        google_reauth_available: false,
      },
    }));
    const o = await getPasskeys();
    expect(o.credentials[0]).toMatchObject({ id: 7, name: 'Laptop', backedUp: true, lastUsedAt: null });
    expect(o).toMatchObject({ recoveryCodesRemaining: 10, hasPassword: true, totpEnabled: false });
    expect(factorChoices(o)).toEqual(['passkey', 'recovery']);
    expect(factorChoices({ credentials: [], totpEnabled: false, recoveryCodesRemaining: 0 })).toEqual([]);
    expect(factorChoices({ credentials: [], totpEnabled: true, recoveryCodesRemaining: 5 })).toEqual([
      'code',
      'recovery',
    ]);
  });

  it('adds a first passkey with the password only, and returns the first recovery codes', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith('/register/start'))
        return { body: { challenge_token: 'r1', options_json: '{"c":1}' } };
      if (path.endsWith('/register/confirm'))
        return { body: { credential: { id: 1, name: 'Laptop' }, recovery_codes: ['aaaa-bbbb'] } };
      return undefined;
    });
    const result = await addPasskey('  Laptop ', { password: 'pw', factor: { kind: 'none' } });
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ['/api/auth/two-factor/webauthn/register/start', { password: 'pw' }],
      [
        '/api/auth/two-factor/webauthn/register/confirm',
        { challenge_token: 'r1', name: 'Laptop', credential_json: 'attestation-for:{"c":1}' },
      ],
    ]);
    expect(result.recoveryCodes).toEqual(['aaaa-bbbb']);
  });

  it('adds another passkey confirmed with an existing one', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith('/register/reauth/start'))
        return { body: { challenge_token: 'a1', options_json: '{"a":1}' } };
      if (path.endsWith('/register/start'))
        return { body: { challenge_token: 'r1', options_json: '{"c":1}' } };
      if (path.endsWith('/register/confirm')) return { body: { credential: { id: 2, name: 'Phone' } } };
      return undefined;
    });
    const result = await addPasskey('Phone', { password: 'pw', factor: { kind: 'passkey' } });
    expect(calls[1]!.body).toEqual({
      password: 'pw',
      reauth_challenge_token: 'a1',
      reauth_credential_json: 'assertion-for:{"a":1}',
    });
    expect(result.recoveryCodes).toEqual([]);
  });

  it('adds with a code or a recovery code (normalised)', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith('/register/start')) return { body: { challenge_token: 'r1', options_json: '{}' } };
      return { body: { credential: { id: 3, name: 'X' } } };
    });
    await addPasskey('X', { password: 'pw', factor: { kind: 'code', code: '123456' } });
    await addPasskey('X', { password: 'pw', factor: { kind: 'recovery', recoveryCode: ' ABCD-EFGH ' } });
    expect(calls[0]!.body).toEqual({ password: 'pw', code: '123456' });
    expect(calls[2]!.body).toEqual({ password: 'pw', recovery_code: 'abcd-efgh' });
  });

  it('renames with PATCH /:id and a trimmed name; checks 1 to 100 characters', async () => {
    const calls = stubEngine(() => ({ body: { id: 7, name: 'Work laptop' } }));
    await renamePasskey(7, ' Work laptop ');
    expect(calls[0]!).toMatchObject({
      method: 'PATCH',
      path: '/api/auth/two-factor/webauthn/7',
      body: { name: 'Work laptop' },
    });
    expect(checkPasskeyName('  ')).toEqual({ ok: false, error: 'Enter a name for this passkey.' });
    expect(checkPasskeyName('x'.repeat(101)).ok).toBe(false);
    expect(checkPasskeyName(` ${'x'.repeat(100)} `)).toEqual({ ok: true, name: 'x'.repeat(100) });
  });

  it('removes with a passkey via delete/start, and stores the fresh token when it was the last method', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith('/delete/start')) return { body: { challenge_token: 'd1', options_json: '{"d":1}' } };
      return { body: { access_token: 'tok-fresh' } };
    });
    const last = await removePasskey(7, { password: 'pw', factor: { kind: 'passkey' } });
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ['/api/auth/two-factor/webauthn/7/delete/start', {}],
      [
        '/api/auth/two-factor/webauthn/7/delete',
        { password: 'pw', challenge_token: 'd1', credential_json: 'assertion-for:{"d":1}' },
      ],
    ]);
    expect(last).toBe(true);
    expect(getSession()?.token).toBe('tok-fresh');
  });

  it('removes with a recovery code; no token answer keeps the session as is', async () => {
    const calls = stubEngine(() => ({ body: {} }));
    const last = await removePasskey(8, {
      password: 'pw',
      factor: { kind: 'recovery', recoveryCode: 'AAAA-BBBB' },
    });
    expect(calls[0]!.body).toEqual({ password: 'pw', recovery_code: 'aaaa-bbbb' });
    expect(last).toBe(false);
    expect(getSession()?.token).toBe('tok');
  });

  it('a refusal arrives as ApiError with the engine code', async () => {
    stubEngine(() => ({
      status: 400,
      body: { errors: [{ type: 'WEBAUTHN_LAST_METHOD_REQUIRED', message: 'x' }] },
    }));
    const err = await removePasskey(8, { password: 'pw', factor: { kind: 'code', code: '123456' } }).catch(
      (e) => e,
    );
    expect(err.codes).toEqual(['WEBAUTHN_LAST_METHOD_REQUIRED']);
    expect(err.message).toBe('Your company requires two-step verification. Add another method first.');
  });

  it('suggests a device name from the browser', () => {
    expect(defaultPasskeyName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows computer');
    expect(defaultPasskeyName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iPhone');
    expect(defaultPasskeyName('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('Mac');
    expect(defaultPasskeyName('Mozilla/5.0 (Linux; Android 15)')).toBe('Android device');
    expect(defaultPasskeyName('')).toBe('This device');
  });
});
