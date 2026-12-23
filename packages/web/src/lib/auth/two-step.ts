import { DEFAULT_APP_NAME } from '@/lib/app-name';
/**
 * Two-step sign-in (M8b, design/m8-security-mfa.md §2.2-2.8): pure helpers shared by the sign-in code page, the
 * setup page and the Sign-in & security page. No network calls here (see `two-step-api.ts`).
 */

/** A pending sign-in: the password was right and the engine wants a second step. */
export interface SigninChallenge {
  /** `verify`: enter a code. `setup`: the company requires two-step and this person has none yet. */
  purpose: 'verify' | 'setup';
  token: string;
  /** Epoch milliseconds after which the engine refuses the token. */
  expiresAt: number;
  /** Method ids the engine offers (`totp`, `recovery_code`, `webauthn`, ...). */
  methods: string[];
  email: string;
}

const CHALLENGE_KEY = 'evenbooks.signin-challenge';
const NOTICE_KEY = 'evenbooks.signin-notice';

/** Reads the engine's challenge answer (snake_case or camelCase); null when it is a normal session answer. */
export function challengeFrom(
  raw: Record<string, unknown>,
  email: string,
  now = Date.now(),
): SigninChallenge | null {
  const verify = Boolean(raw.two_factor_required ?? raw.twoFactorRequired);
  const setup = Boolean(raw.two_factor_setup_required ?? raw.twoFactorSetupRequired);
  const token = (raw.challenge_token ?? raw.challengeToken) as string | undefined;
  if (!(verify || setup) || !token) return null;
  const purpose =
    raw.purpose === 'setup' || raw.purpose === 'verify' ? raw.purpose : setup ? 'setup' : 'verify';
  const seconds = Number(
    raw.challenge_expires_in ?? raw.challengeExpiresIn ?? (purpose === 'setup' ? 600 : 300),
  );
  const list = (raw.available_methods ?? raw.availableMethods ?? []) as Array<{ id?: string } | string>;
  const methods = list
    .map((m) => (typeof m === 'string' ? m : m?.id))
    .filter((m): m is string => typeof m === 'string');
  return { purpose, token, expiresAt: now + seconds * 1000, methods, email };
}

export function challengeExpired(c: SigninChallenge, now = Date.now()): boolean {
  return now >= c.expiresAt;
}

/** Kept in sessionStorage (this tab only) so a reload of the code page keeps the pending sign-in. */
export function saveChallenge(c: SigninChallenge): void {
  try {
    sessionStorage.setItem(CHALLENGE_KEY, JSON.stringify(c));
  } catch {
    /* ignore */
  }
}

export function loadChallenge(): SigninChallenge | null {
  try {
    const raw = sessionStorage.getItem(CHALLENGE_KEY);
    const c = raw ? (JSON.parse(raw) as SigninChallenge) : null;
    return c && typeof c.token === 'string' && typeof c.expiresAt === 'number' ? c : null;
  } catch {
    return null;
  }
}

export function clearChallenge(): void {
  try {
    sessionStorage.removeItem(CHALLENGE_KEY);
  } catch {
    /* ignore */
  }
}

/** A one-off message for the sign-in page (e.g. why the user was signed out). */
export function setSigninNotice(text: string): void {
  try {
    sessionStorage.setItem(NOTICE_KEY, text);
  } catch {
    /* ignore */
  }
}

export function takeSigninNotice(): string | null {
  try {
    const text = sessionStorage.getItem(NOTICE_KEY);
    sessionStorage.removeItem(NOTICE_KEY);
    return text;
  } catch {
    return null;
  }
}

export const NOTICES = {
  expired: 'Your sign-in timed out before the code was entered. Sign in again.',
  setupRequired: 'Your company now asks everyone to use two-step verification. Sign in again to set it up.',
  sessionExpired: 'Your sign-in expired. Sign in again to continue.',
  revoked: 'You were signed out. Sign in again to continue.',
  signedOutEverywhere: 'You are signed out on every device, this one included.',
} as const;

/** Digits only, at most 6 (pasted codes often carry spaces). */
export function normalizeCode(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

export const isCompleteCode = (value: string) => /^\d{6}$/.test(value);

/** Recovery codes look like `abcd-efgh-jkmn-pqrs`; accept any case and stray spaces. */
export function normalizeRecoveryCode(value: string): string {
  return value.trim().replace(/\s+/g, '').toLowerCase();
}

/** The manual-entry key in groups of four, easier to type into an authenticator app. */
export function formatSecret(secret: string): string {
  return (secret.replace(/\s+/g, '').match(/.{1,4}/g) ?? []).join(' ');
}

/** File name of the download, from the program name: `my-books-recovery-codes.txt`. */
export function recoveryCodesFileName(appName: string = DEFAULT_APP_NAME): string {
  const slug = appName
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'evenbooks'}-recovery-codes.txt`;
}

/** Text of the downloadable recovery-code file. */
export function recoveryCodesText(
  codes: string[],
  email?: string,
  now = new Date(),
  appName: string = DEFAULT_APP_NAME,
): string {
  return [
    `${appName} recovery codes`,
    email ? `Account: ${email}` : null,
    `Created: ${now.toISOString().slice(0, 10)}`,
    '',
    'Each code signs you in once when you cannot use your authenticator app.',
    'Keep them somewhere safe and private.',
    '',
    ...codes,
    '',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

/** Methods shown as words in the member list. */
export function methodLabel(method: string): string {
  switch (method) {
    case 'totp':
      return 'Authenticator app';
    case 'webauthn':
      return 'Passkey or security key';
    case 'recovery_code':
      return 'Recovery code';
    case 'email_otp':
      return 'Email code';
    default:
      return method;
  }
}

/** Setup flow (enrolment): scan → confirm code → save recovery codes → done. */
export type SetupState =
  | { step: 'starting' }
  | { step: 'scan'; secret: string; otpauthUrl: string; error?: string }
  | { step: 'codes'; codes: string[]; saved: boolean }
  | { step: 'done' }
  | { step: 'failed'; error: string };

export type SetupEvent =
  | { type: 'started'; secret: string; otpauthUrl: string }
  | { type: 'startFailed'; error: string }
  | { type: 'confirmFailed'; error: string }
  | { type: 'confirmed'; codes: string[] }
  | { type: 'toggleSaved'; saved: boolean }
  | { type: 'finish' };

export function setupReducer(state: SetupState, event: SetupEvent): SetupState {
  switch (event.type) {
    case 'started':
      return { step: 'scan', secret: event.secret, otpauthUrl: event.otpauthUrl };
    case 'startFailed':
      return { step: 'failed', error: event.error };
    case 'confirmFailed':
      return state.step === 'scan' ? { ...state, error: event.error } : state;
    case 'confirmed':
      return state.step === 'scan' ? { step: 'codes', codes: event.codes, saved: false } : state;
    case 'toggleSaved':
      return state.step === 'codes' ? { ...state, saved: event.saved } : state;
    case 'finish':
      // Codes are shown once: never leave the codes step until the person says they saved them.
      return state.step === 'codes' && state.saved ? { step: 'done' } : state;
  }
}
