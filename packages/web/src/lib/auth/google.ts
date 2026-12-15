/**
 * Google sign-in (G37, design/m8-g36-g37-passkeys-google.md §3.1 and §3.4): pure helpers for the callback page
 * and the sign-in page, plus the one engine call the callback needs before a session exists.
 *
 * The engine's `GET /api/auth/google/callback` sends the browser to `GOOGLE_AUTH_SUCCESS_REDIRECT_URL` with either
 * a session (`#token=&user_id=&tenant_id=&organization_id=`) or a second-step challenge
 * (`#challenge_token=&purpose=&expires_in=&methods=a,b&default_method=`) in the URL fragment, or to
 * `GOOGLE_AUTH_FAILURE_REDIRECT_URL?error=<code>` when sign-in fails.
 */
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
 * Reads the callback URL's fragment (and query, which older engines used). Fragment values win. Never throws:
 * anything unusable is the generic error.
 */
export function parseGoogleCallback(hash: string, search = '', now = Date.now()): GoogleCallback {
  const fromQuery = new URLSearchParams(search.replace(/^\?/, ''));
  const fromHash = new URLSearchParams(hash.replace(/^#/, ''));
  const get = (key: string) => fromHash.get(key) ?? fromQuery.get(key);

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

  return { kind: 'error', code: safeGoogleErrorCode(get('error')) ?? GENERIC_GOOGLE_ERROR };
}

/**
 * Plain wording for the `?error=` codes the engine's Google guard and callback send to the sign-in page. The code
 * is matched against this fixed list; its text is never shown.
 */
const GOOGLE_ERROR_TEXT: Record<string, string> = {
  account_inactive: 'This account is turned off. Ask your company admin.',
  no_active_workspace: 'This account is not part of a company yet.',
  access_denied: 'Google sign-in was cancelled.',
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
