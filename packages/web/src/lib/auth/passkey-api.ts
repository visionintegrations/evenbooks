/**
 * Engine calls for passkeys (G36, design/m8-g36-g37-passkeys-google.md §1). Bodies are snake_case on the wire;
 * `request()` camelises answers. `options_json` and `credential_json` are JSON strings: the browser part lives in
 * `webauthn.ts`.
 * - Passwordless sign-in: `/auth/signin/passkey/options` + `/verify` (the passkey counts as both steps).
 * - Second step with a passkey: `/auth/signin/mfa/prepare` + `/verify`, method `webauthn`.
 * - Management: `/auth/two-factor/webauthn` (`WebAuthn.controller.ts`).
 */
import { request } from '@/data/engine/http';
import { camelize } from '@/lib/api/normalize';
import type { Session } from '@/lib/auth/session';
import { sessionFrom } from '@/lib/auth/signin';
import { normalizeRecoveryCode, type SigninChallenge } from '@/lib/auth/two-step';
import { keepFreshToken } from '@/lib/auth/two-step-api';
import { createPasskey, assertPasskey } from '@/lib/auth/webauthn';

interface OptionsAnswer {
  challengeToken: string;
  optionsJson: string;
}

// --- Passwordless sign-in --------------------------------------------------------------------------------------

/**
 * Reads the signed-in person's email with a token that is not stored yet: a passkey sign-in has no typed email,
 * and the stored session needs one.
 */
export async function accountEmail(session: Session): Promise<string> {
  const response = await globalThis.fetch(
    new Request(new URL('/api/auth/account', globalThis.location?.origin ?? 'http://127.0.0.1').toString(), {
      headers: { authorization: `Bearer ${session.token}`, 'organization-id': session.organizationId },
    }),
  );
  if (!response.ok) return '';
  const raw = camelize<{ email?: string; data?: { email?: string } }>(await response.json());
  return raw?.email ?? raw?.data?.email ?? '';
}

/** Options, the browser prompt, verify, then the email: a whole session, never a second step. */
export async function signInWithPasskey(): Promise<Session> {
  const start = await request<OptionsAnswer>('POST', '/api/auth/signin/passkey/options', {
    body: { remember_me: false },
  });
  const credentialJson = await assertPasskey(start.optionsJson);
  const raw = await request<Record<string, unknown>>('POST', '/api/auth/signin/passkey/verify', {
    body: { challenge_token: start.challengeToken, credential_json: credentialJson },
  });
  const session = sessionFrom(raw, '');
  return { ...session, email: await accountEmail(session) };
}

// --- Second step with a passkey --------------------------------------------------------------------------------

export async function completeSigninWithPasskey(challenge: SigninChallenge): Promise<Session> {
  const prepared = await request<{ optionsJson?: string }>('POST', '/api/auth/signin/mfa/prepare', {
    body: { challenge_token: challenge.token, method: 'webauthn' },
  });
  if (!prepared.optionsJson) throw new Error('The server did not offer a passkey for this sign-in.');
  const credentialJson = await assertPasskey(prepared.optionsJson);
  const raw = await request<Record<string, unknown>>('POST', '/api/auth/signin/mfa/verify', {
    body: { challenge_token: challenge.token, method: 'webauthn', credential_json: credentialJson },
  });
  const session = sessionFrom(raw, challenge.email);
  return session.email ? session : { ...session, email: await accountEmail(session) };
}

// --- Management ------------------------------------------------------------------------------------------------

export interface PasskeyCredential {
  id: number;
  name: string;
  deviceType?: string | null;
  backedUp?: boolean;
  transports?: string[];
  lastUsedAt: string | null;
  createdAt: string | null;
}

export interface PasskeyOverview {
  credentials: PasskeyCredential[];
  recoveryCodesRemaining: number;
  hasPassword: boolean;
  totpEnabled: boolean;
  googleReauthAvailable: boolean;
}

export async function getPasskeys(): Promise<PasskeyOverview> {
  const raw = await request<Partial<PasskeyOverview>>('GET', '/api/auth/two-factor/webauthn');
  return {
    credentials: raw.credentials ?? [],
    recoveryCodesRemaining: raw.recoveryCodesRemaining ?? 0,
    // Older engines leave it out; every account made with the sign-up form has a password.
    hasPassword: raw.hasPassword !== false,
    totpEnabled: Boolean(raw.totpEnabled),
    googleReauthAvailable: Boolean(raw.googleReauthAvailable),
  };
}

/** How the person proves it is them before a passkey is added or removed. */
export type PasskeyFactor =
  | { kind: 'passkey' }
  | { kind: 'code'; code: string }
  | { kind: 'recovery'; recoveryCode: string }
  | { kind: 'none' };

export interface PasskeyProof {
  password?: string;
  factor: PasskeyFactor;
}

/** The factor kinds this person can use, in the order the dialog offers them. */
export function factorChoices(
  o: Pick<PasskeyOverview, 'credentials' | 'totpEnabled' | 'recoveryCodesRemaining'>,
) {
  const kinds: Array<PasskeyFactor['kind']> = [];
  if (o.credentials.length > 0) kinds.push('passkey');
  if (o.totpEnabled) kinds.push('code');
  if (o.credentials.length > 0 || o.totpEnabled || o.recoveryCodesRemaining > 0) kinds.push('recovery');
  return kinds;
}

/** Adds a passkey on this device. Returns the recovery codes when this was the first two-step method. */
export async function addPasskey(
  name: string,
  proof: PasskeyProof,
): Promise<{ credential: PasskeyCredential; recoveryCodes: string[] }> {
  const body: Record<string, string> = {};
  if (proof.password) body.password = proof.password;
  const f = proof.factor;
  if (f.kind === 'passkey') {
    const reauth = await request<OptionsAnswer>(
      'POST',
      '/api/auth/two-factor/webauthn/register/reauth/start',
      {
        body: {},
      },
    );
    body.reauth_challenge_token = reauth.challengeToken;
    body.reauth_credential_json = await assertPasskey(reauth.optionsJson);
  } else if (f.kind === 'code') body.code = f.code;
  else if (f.kind === 'recovery') body.recovery_code = normalizeRecoveryCode(f.recoveryCode);

  const start = await request<OptionsAnswer>('POST', '/api/auth/two-factor/webauthn/register/start', {
    body,
  });
  const credentialJson = await createPasskey(start.optionsJson);
  const raw = await request<{ credential: PasskeyCredential; recoveryCodes?: string[] }>(
    'POST',
    '/api/auth/two-factor/webauthn/register/confirm',
    { body: { challenge_token: start.challengeToken, name: name.trim(), credential_json: credentialJson } },
  );
  return { credential: raw.credential, recoveryCodes: raw.recoveryCodes ?? [] };
}

export const PASSKEY_NAME_MAX = 100;

/** Trimmed name, or an error message when it is empty or too long. */
export function checkPasskeyName(name: string): { ok: true; name: string } | { ok: false; error: string } {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, error: 'Enter a name for this passkey.' };
  if (trimmed.length > PASSKEY_NAME_MAX) {
    return { ok: false, error: `Use ${PASSKEY_NAME_MAX} characters or fewer.` };
  }
  return { ok: true, name: trimmed };
}

export function renamePasskey(id: number, name: string): Promise<PasskeyCredential> {
  return request<PasskeyCredential>('PATCH', '/api/auth/two-factor/webauthn/{id}', {
    path: { id },
    body: { name: name.trim() },
  });
}

/**
 * Removes a passkey. When it was the last two-step method the engine ends the other sessions and answers with a
 * fresh token for this one, which is stored here. Returns true in that case.
 */
export async function removePasskey(id: number, proof: PasskeyProof): Promise<boolean> {
  const body: Record<string, string> = {};
  if (proof.password) body.password = proof.password;
  const f = proof.factor;
  if (f.kind === 'passkey') {
    const start = await request<OptionsAnswer>('POST', '/api/auth/two-factor/webauthn/{id}/delete/start', {
      path: { id },
      body: {},
    });
    body.challenge_token = start.challengeToken;
    body.credential_json = await assertPasskey(start.optionsJson);
  } else if (f.kind === 'code') body.code = f.code;
  else if (f.kind === 'recovery') body.recovery_code = normalizeRecoveryCode(f.recoveryCode);

  const raw = await request<{ accessToken?: string } | undefined>(
    'POST',
    '/api/auth/two-factor/webauthn/{id}/delete',
    { path: { id }, body },
  );
  keepFreshToken(raw?.accessToken);
  return Boolean(raw?.accessToken);
}

/** A starting name for a new passkey, from the kind of device (the person can change it). */
export function defaultPasskeyName(userAgent = globalThis.navigator?.userAgent ?? ''): string {
  if (/iPhone/i.test(userAgent)) return 'iPhone';
  if (/iPad/i.test(userAgent)) return 'iPad';
  if (/Android/i.test(userAgent)) return 'Android device';
  if (/Windows/i.test(userAgent)) return 'Windows computer';
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'Mac';
  if (/CrOS/i.test(userAgent)) return 'Chromebook';
  if (/Linux/i.test(userAgent)) return 'Linux computer';
  return 'This device';
}
