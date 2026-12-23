/**
 * Google sign-in (G37, design/m8-g36-g37-passkeys-google.md §3.1 and §3.4): pure helpers for the callback page
 * and the sign-in page, plus the one engine call the callback needs before a session exists.
 *
 * The engine's `GET /api/auth/google/callback` sends the browser to `GOOGLE_AUTH_SUCCESS_REDIRECT_URL` with either
 * a session (`#token=&user_id=&tenant_id=&organization_id=`) or a second-step challenge
 * (`#challenge_token=&purpose=&expires_in=&methods=a,b&default_method=`) in the URL fragment, or to
 * `GOOGLE_AUTH_FAILURE_REDIRECT_URL?error=<code>` when sign-in fails.
 */
import { inviteReturnPath } from './return-path';
import type { Session } from './session';
import type { SigninChallenge } from './two-step';

export type GoogleCallback =
  | { kind: 'session'; token: string; organizationId: string; tenantId?: number; userId?: number }
  | { kind: 'challenge'; challenge: SigninChallenge }
  | { kind: 'error'; code: string };

/** Error codes are short snake_case words; anything else is treated as the generic failure. */
const CODE_PATTERN = /^[a-z0-9_]{1,64}$/i;
export const GENERIC_GOOGLE_ERROR = 'google_auth_failed';

export function safeGoogleErrorCode(value: unknown): string | undefined {
  return typeof value === 'string' && CODE_PATTERN.test(value) ? value : undefined;
}

const toInt = (v: string | null): number | undefined => {
  if (v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isInteger(n) ? n : undefined;
};

/**
 * Reads the callback URL's fragment, where the engine puts the session or challenge. Only an `error` code is also
 * read from the query. Never throws: anything unusable is the generic error.
 */
export function parseGoogleCallback(hash: string, search = '', now = Date.now()): GoogleCallback {
  const fromQuery = new URLSearchParams(search.replace(/^\?/, ''));
  const fromHash = new URLSearchParams(hash.replace(/^#/, ''));
  const get = (key: string) => fromHash.get(key);

  const challengeToken = get('challenge_token');
  if (challengeToken) {
    const purpose = get('purpose') === 'setup' ? 'setup' : 'verify';
    const seconds = toInt(get('expires_in')) ?? (purpose === 'setup' ? 600 : 300);
    const methods = (get('methods') ?? '')
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);
    // No session yet, so no email: the second step fills it in from /api/auth/account when it signs in.
    return {
      kind: 'challenge',
      challenge: { purpose, token: challengeToken, expiresAt: now + seconds * 1000, methods, email: '' },
    };
  }

  const token = get('token');
  const organizationId = get('organization_id');
  if (token && organizationId) {
    return {
      kind: 'session',
      token,
      organizationId,
      tenantId: toInt(get('tenant_id')),
      userId: toInt(get('user_id')),
    };
  }

  const error = get('error') ?? fromQuery.get('error');
  return { kind: 'error', code: safeGoogleErrorCode(error) ?? GENERIC_GOOGLE_ERROR };
}

/**
 * This tab's pending Google sign-in (sessionStorage): set when the person clicks "Sign in with Google", taken by the
 * callback page. The callback finishes a sign-in only when this tab started one in the last 10 minutes.
 */
const PENDING_KEY = 'evenbooks.google-signin';
export const PENDING_MAX_AGE_MS = 10 * 60 * 1000;
export const NOT_STARTED_ERROR = 'google_signin_not_started';

export function markGoogleSigninStarted(now = Date.now(), returnTo?: string): void {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    sessionStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ id, at: now, returnTo: inviteReturnPath(returnTo) }),
    );
  } catch {
    /* ignore */
  }
}

/** The invitation page the pending Google sign-in was started from, if any. Read before it is taken. */
export function googleReturnPath(): string | undefined {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    const marker = raw ? (JSON.parse(raw) as { returnTo?: unknown }) : null;
    return inviteReturnPath(marker?.returnTo) ?? undefined;
  } catch {
    return undefined;
  }
}

/** True when this tab started a Google sign-in less than 10 minutes ago. Always clears the marker. */
export function takeGoogleSigninStarted(now = Date.now()): boolean {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
    const marker = raw ? (JSON.parse(raw) as { id?: unknown; at?: unknown }) : null;
    if (!marker || typeof marker.id !== 'string' || marker.id.length < 16 || typeof marker.at !== 'number') {
      return false;
    }
    const age = now - marker.at;
    return age >= 0 && age < PENDING_MAX_AGE_MS;
  } catch {
    return false;
  }
}

/**
 * Plain wording for the `?error=` codes the engine's Google guard and callback send to the sign-in page. The code
 * is matched against this fixed list; its text is never shown.
 */
const GOOGLE_ERROR_TEXT: Record<string, string> = {
  account_inactive: 'This account is turned off. Ask your company admin.',
  no_active_workspace: 'This account is not part of a company yet.',
  access_denied: 'Google sign-in was cancelled.',
  invitation_pending:
    'You have an invitation waiting. Open the link in your invitation email to join. If it has expired, ask the person who invited you to send a new one.',
  [NOT_STARTED_ERROR]: 'Sign-in could not be completed. Start again.',
};
const GENERIC_TEXT = 'Google sign-in did not work. Try again or use your password.';

export function googleErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  return GOOGLE_ERROR_TEXT[code] ?? GENERIC_TEXT;
}

/**
 * Reads the signed-in person's email with a token that is not stored yet (Google callback, or a second step begun
 * by Google). Sent straight to fetch so the shared client's 401 sign-out never runs for it.
 */
export async function fetchAccountEmail(token: string, organizationId: string): Promise<string> {
  const response = await globalThis.fetch(
    new Request(new URL('/api/auth/account', globalThis.location?.origin ?? 'http://127.0.0.1').toString(), {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, 'organization-id': organizationId },
    }),
  );
  if (!response.ok) throw new Error(`Could not read the account (HTTP ${response.status}).`);
  const body = (await response.json()) as { email?: unknown; data?: { email?: unknown } };
  const email = body?.email ?? body?.data?.email;
  if (typeof email !== 'string' || !email) throw new Error('The account answer had no email.');
  return email;
}

/** Fills in a missing email (a second step begun by Google). Keeps the session as it is if the lookup fails. */
export async function withAccountEmail(session: Session): Promise<Session> {
  if (session.email || session.mode !== 'api') return session;
  try {
    return { ...session, email: await fetchAccountEmail(session.token, session.organizationId) };
  } catch {
    return session;
  }
}
