import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubEngine } from '@/test/stub-engine';
import {
  fetchAccountEmail,
  markGoogleSigninStarted,
  PENDING_MAX_AGE_MS,
  takeGoogleSigninStarted,
  googleErrorMessage,
  parseGoogleCallback,
  safeGoogleErrorCode,
  withAccountEmail,
} from './google';

const NOW = 1_700_000_000_000;

describe('parseGoogleCallback (G37)', () => {
  it('reads a session from the fragment the engine sends', () => {
    expect(
      parseGoogleCallback('#token=jwt.abc&user_id=7&tenant_id=3&organization_id=org-1', '', NOW),
    ).toEqual({
      kind: 'session',
      token: 'jwt.abc',
      organizationId: 'org-1',
      tenantId: 3,
      userId: 7,
    });
  });

  it('reads a second-step challenge (methods comma-separated, email left empty)', () => {
    expect(
      parseGoogleCallback(
        '#challenge_token=ch-1&purpose=verify&expires_in=300&methods=totp%2Crecovery_code&default_method=totp',
        '',
        NOW,
      ),
    ).toEqual({
      kind: 'challenge',
      challenge: {
        purpose: 'verify',
        token: 'ch-1',
        expiresAt: NOW + 300_000,
        methods: ['totp', 'recovery_code'],
        email: '',
      },
    });
  });

  it('reads a required-setup challenge with the default expiry when none is given', () => {
    const r = parseGoogleCallback('#challenge_token=ch-2&purpose=setup', '', NOW);
    expect(r).toMatchObject({
      kind: 'challenge',
      challenge: { purpose: 'setup', expiresAt: NOW + 600_000, methods: [] },
    });
  });

  it('reads the session and challenge only from the fragment; an error code also from the query', () => {
    expect(parseGoogleCallback('', '?token=q&organization_id=o', NOW)).toEqual({
      kind: 'error',
      code: 'google_auth_failed',
    });
    expect(parseGoogleCallback('', '?challenge_token=c', NOW)).toMatchObject({ kind: 'error' });
    expect(parseGoogleCallback('', '?error=access_denied', NOW)).toEqual({
      kind: 'error',
      code: 'access_denied',
    });
  });

  it('treats an error code, a token without a company or an empty URL as an error', () => {
    expect(parseGoogleCallback('', '?error=access_denied')).toEqual({ kind: 'error', code: 'access_denied' });
    expect(parseGoogleCallback('#token=only')).toEqual({ kind: 'error', code: 'google_auth_failed' });
    expect(parseGoogleCallback('')).toEqual({ kind: 'error', code: 'google_auth_failed' });
    expect(parseGoogleCallback('#error=<script>')).toEqual({ kind: 'error', code: 'google_auth_failed' });
  });
});

describe('Google error wording', () => {
  it('maps each engine code to fixed text and anything else to the generic text', () => {
    expect(googleErrorMessage('account_inactive')).toBe(
      'This account is turned off. Ask your company admin.',
    );
    expect(googleErrorMessage('no_active_workspace')).toBe('This account is not part of a company yet.');
    expect(googleErrorMessage('access_denied')).toBe('Google sign-in was cancelled.');
    expect(googleErrorMessage('invitation_pending')).toBe(
      'You have an invitation waiting. Open the link in your invitation email to join. If it has expired, ask the person who invited you to send a new one.',
    );
    expect(googleErrorMessage('google_auth_failed')).toBe(
      'Google sign-in did not work. Try again or use your password.',
    );
    expect(googleErrorMessage('something_new')).toBe(
      'Google sign-in did not work. Try again or use your password.',
    );
    expect(googleErrorMessage(undefined)).toBeNull();
  });

  it('only accepts short snake_case codes', () => {
    expect(safeGoogleErrorCode('access_denied')).toBe('access_denied');
    expect(safeGoogleErrorCode('a b')).toBeUndefined();
    expect(safeGoogleErrorCode(42)).toBeUndefined();
  });
});

describe('account email lookup', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the not-yet-stored token and company', async () => {
    const seen: Request[] = [];
    stubEngine((req) => {
      seen.push(req);
      return { body: { id: 1, email: 'pat@example.com' } };
    });
    expect(await fetchAccountEmail('tok', 'org-9')).toBe('pat@example.com');
    const [req] = seen as [Request];
    expect(new URL(req.url).pathname).toBe('/api/auth/account');
    expect(req.headers.get('authorization')).toBe('Bearer tok');
    expect(req.headers.get('organization-id')).toBe('org-9');
  });

  it('withAccountEmail fills an empty email and keeps the session if the lookup fails', async () => {
    const s = { mode: 'api' as const, token: 't', organizationId: 'o', email: '' };
    stubEngine(() => ({ body: { email: 'pat@example.com' } }));
    expect((await withAccountEmail(s)).email).toBe('pat@example.com');
    stubEngine(() => ({ status: 401, body: {} }));
    expect(await withAccountEmail(s)).toEqual(s);
    const withEmail = { ...s, email: 'x@example.com' };
    expect(await withAccountEmail(withEmail)).toBe(withEmail);
  });
});

describe('pending Google sign-in marker', () => {
  afterEach(() => sessionStorage.clear());

  it('is missing until this tab starts a sign-in', () => {
    expect(takeGoogleSigninStarted(NOW)).toBe(false);
  });

  it('is accepted once within 10 minutes, then cleared', () => {
    markGoogleSigninStarted(NOW);
    const stored = JSON.parse(sessionStorage.getItem('evenbooks.google-signin') ?? '{}');
    expect(stored.id).toMatch(/^[0-9a-f]{32}$/);
    expect(takeGoogleSigninStarted(NOW + PENDING_MAX_AGE_MS - 1)).toBe(true);
    expect(sessionStorage.getItem('evenbooks.google-signin')).toBeNull();
    expect(takeGoogleSigninStarted(NOW + 1)).toBe(false);
  });

  it('is rejected (and cleared) once it is 10 minutes old', () => {
    markGoogleSigninStarted(NOW);
    expect(takeGoogleSigninStarted(NOW + PENDING_MAX_AGE_MS)).toBe(false);
    expect(sessionStorage.getItem('evenbooks.google-signin')).toBeNull();
  });

  it('is rejected when it was not written by this app', () => {
    sessionStorage.setItem('evenbooks.google-signin', JSON.stringify({ id: 'x', at: NOW }));
    expect(takeGoogleSigninStarted(NOW)).toBe(false);
  });
});
