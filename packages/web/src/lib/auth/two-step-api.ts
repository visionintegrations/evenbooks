/**
 * Engine calls for two-step sign-in (M8b). Routes and payloads are the engine's own (snake_case on the wire):
 * - sign-in second step: `Auth/Auth.controller.ts` (`/auth/signin/2fa`, `/auth/signin/2fa/setup[/confirm]`)
 * - self-service: `Auth/two-factor/TwoFactor.controller.ts` (`/auth/two-factor/*`), passkeys list from
 *   `WebAuthn.controller.ts`
 * - company rule: `OrganizationTwoFactor.controller.ts` (`/organization/two-factor`)
 * - Evenbooks M8a: `ob/Security/Security.controller.ts` (members, admin reset, events, sign out everywhere)
 * `request()` camelises answers and throws `ApiError` (with the engine's `errors[].type` codes) on failure.
 */
import { request } from '@/data/engine/http';
import { getSession, setSession, type Session } from '@/lib/auth/session';
import { sessionFrom } from '@/lib/auth/signin';
import { normalizeRecoveryCode, type SigninChallenge } from '@/lib/auth/two-step';

/** Either a 6-digit code from the app or one recovery code. */
export type SecondFactor = { code: string } | { recoveryCode: string };

const factorBody = (f: SecondFactor) =>
  'code' in f ? { code: f.code } : { recovery_code: normalizeRecoveryCode(f.recoveryCode) };

// --- Sign-in second step -------------------------------------------------------------------------------------

export async function completeSignin(challenge: SigninChallenge, factor: SecondFactor): Promise<Session> {
  const raw = await request<Record<string, unknown>>('POST', '/api/auth/signin/2fa', {
    body: { challenge_token: challenge.token, ...factorBody(factor) },
  });
  return sessionFrom(raw, challenge.email);
}

export interface TotpSetup {
  secret: string;
  otpauthUrl: string;
}

export function startSigninSetup(challenge: SigninChallenge): Promise<TotpSetup> {
  return request<TotpSetup>('POST', '/api/auth/signin/2fa/setup', {
    body: { challenge_token: challenge.token },
  });
}

export async function confirmSigninSetup(
  challenge: SigninChallenge,
  code: string,
): Promise<{ session: Session; recoveryCodes: string[] }> {
  const raw = await request<Record<string, unknown>>('POST', '/api/auth/signin/2fa/setup/confirm', {
    body: { challenge_token: challenge.token, code },
  });
  return {
    session: sessionFrom(raw, challenge.email),
    recoveryCodes: (raw.recoveryCodes as string[] | undefined) ?? [],
  };
}

// --- The signed-in person's own two-step -----------------------------------------------------------------------

export interface TwoStepStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesRemaining: number;
  pendingSetup: boolean;
}

export const getTwoStepStatus = () => request<TwoStepStatus>('GET', '/api/auth/two-factor');

export const startTwoStepSetup = () => request<TotpSetup>('POST', '/api/auth/two-factor/setup', { body: {} });

export async function confirmTwoStepSetup(code: string): Promise<string[]> {
  const raw = await request<{ recoveryCodes?: string[] }>('POST', '/api/auth/two-factor/setup/confirm', {
    body: { code },
  });
  return raw.recoveryCodes ?? [];
}

export async function regenerateRecoveryCodes(password: string, factor: SecondFactor): Promise<string[]> {
  const raw = await request<{ recoveryCodes?: string[] }>('POST', '/api/auth/two-factor/recovery-codes', {
    body: { password, ...factorBody(factor) },
  });
  return raw.recoveryCodes ?? [];
}

/** Turning two-step off ends the person's other sessions; this one gets a fresh token, stored here. */
export async function disableTwoStep(password: string, factor: SecondFactor): Promise<void> {
  const raw = await request<{ accessToken?: string }>('POST', '/api/auth/two-factor/disable', {
    body: { password, ...factorBody(factor) },
  });
  keepFreshToken(raw.accessToken);
}

export function keepFreshToken(token: string | undefined): void {
  const session = getSession();
  if (token && session?.mode === 'api') setSession({ ...session, token });
}

export interface Passkey {
  id: number;
  name: string;
  lastUsedAt: string | null;
  createdAt?: string | null;
  backedUp?: boolean;
}

export async function listPasskeys(): Promise<Passkey[]> {
  const raw = await request<{ credentials?: Passkey[] }>('GET', '/api/auth/two-factor/webauthn');
  return raw.credentials ?? [];
}

/** Ends every session of this person, this one included. */
export const signOutEverywhere = () =>
  request<{ revoked: boolean }>('POST', '/api/ob/auth/sessions/revoke', { body: {} });

// --- Company administration ------------------------------------------------------------------------------------

export async function getCompanyRequiresTwoStep(): Promise<boolean> {
  const raw = await request<{ required?: boolean }>('GET', '/api/organization/two-factor');
  return Boolean(raw.required);
}

export async function setCompanyRequiresTwoStep(required: boolean): Promise<boolean> {
  const raw = await request<{ required?: boolean }>('PUT', '/api/organization/two-factor', {
    body: { required },
  });
  return Boolean(raw.required);
}

export interface MemberSecurity {
  userId: number;
  email: string;
  firstName: string;
  lastName: string;
  twoFactorEnabled: boolean;
  methods: string[];
  recoveryCodesRemaining: number;
  lastSignInAt: string | null;
}

export async function listMemberSecurity(): Promise<MemberSecurity[]> {
  const raw = await request<{ users?: MemberSecurity[] }>('GET', '/api/ob/users/security');
  return raw.users ?? [];
}

/** An administrator turns off another member's two-step; needs the admin's own password (and code if they use it). */
export function resetMemberTwoStep(
  userId: number,
  password: string,
  factor?: SecondFactor | null,
): Promise<{ reset: boolean }> {
  return request<{ reset: boolean }>('POST', '/api/ob/users/{id}/two-factor/reset', {
    path: { id: userId },
    body: { password, ...(factor ? factorBody(factor) : {}) },
  });
}

export interface SecurityEvent {
  id: number;
  event: string;
  userId: number | null;
  actorUserId: number | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  detail: Record<string, unknown> | null;
}

export interface SecurityEventsPage {
  events: SecurityEvent[];
  pagination: { page: number; pageSize: number; total: number };
}

export function listSecurityEvents(page = 1, pageSize = 20): Promise<SecurityEventsPage> {
  return request<SecurityEventsPage>('GET', '/api/ob/security/events', {
    query: { page, page_size: pageSize },
  });
}
