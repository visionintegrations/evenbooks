import { useSyncExternalStore } from 'react';
import { clearClassicCookies, writeClassicCookies } from './classic-cookies';
import { takeSigninNotice } from './two-step';

/**
 * The signed-in session.
 *
 * `mode: 'api'` comes from a real sign-in against the engine (POST /api/auth/signin).
 * `mode: 'demo'` is the "Explore with sample data" entry on the login page: no backend, every screen reads
 * the in-repo fixtures. `src/data/source.ts` picks the data source from this mode.
 *
 * Stored in localStorage so a reload keeps you signed in. Phase 2 moves the token to an httpOnly cookie
 * once the engine supports it (localStorage is readable by any script on the origin).
 *
 * A real (API) session is also copied into the classic app's cookies so `/classic` opens signed in
 * (`classic-cookies.ts`); sign-out clears them.
 */
export interface Session {
  mode: 'api' | 'demo';
  token: string;
  organizationId: string;
  tenantId?: number;
  userId?: number;
  email: string;
}

const KEY = 'evenbooks.session';

/**
 * The company-setup build job id (sessionStorage), kept across a reload of `/setup`. It belongs to one
 * user and company, so it is stored with their ids and cleared on sign-out.
 */
export const SETUP_JOB_KEY = 'evenbooks.setup-job';
/**
 * The build of a company being added from Add a company (sessionStorage): its organization id, job id and form
 * values, kept across a reload of `/companies/new`. It belongs to one user; cleared on sign-out.
 */
export const NEW_COMPANY_JOB_KEY = 'evenbooks.new-company-job';
/**
 * When this session last changed its password (sessionStorage), so the profile page can say "Password changed"
 * after the token swap remounts it. Cleared on sign-out.
 */
export const PASSWORD_CHANGED_KEY = 'evenbooks.password-changed';
/** The business name typed at sign-up (sessionStorage), waiting for company setup. Cleared on sign-out. */
export const PENDING_COMPANY_KEY = 'evenbooks.pendingCompanyName';
const listeners = new Set<() => void>();
let cached: Session | null | undefined;
let endedByEngine = false;

function read(): Session | null {
  if (cached !== undefined) return cached;
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Session) : null;
    const known = parsed?.mode === 'api' || parsed?.mode === 'demo';
    cached = parsed && known && parsed.token && parsed.organizationId ? parsed : null;
  } catch {
    cached = null;
  }
  return cached;
}

export function getSession(): Session | null {
  return read();
}

export function setSession(session: Session | null, opts: { endedByEngine?: boolean } = {}): void {
  const previous = read();
  cached = session;
  endedByEngine = session === null && opts.endedByEngine === true;
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session));
    else localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  if (session) writeClassicCookies(session);
  else clearClassicCookies();
  // Why the last session ended no longer matters once signed in again.
  if (session && !previous) takeSigninNotice();
  // Sign-out, or signing in as someone else, must not leave the last person's pending company name behind.
  const otherUser =
    session !== null &&
    previous !== null &&
    (previous.userId !== session.userId || previous.email.toLowerCase() !== session.email.toLowerCase());
  if (otherUser) {
    try {
      sessionStorage.removeItem(PENDING_COMPANY_KEY);
    } catch {
      /* ignore */
    }
  }
  if (!session) {
    try {
      sessionStorage.removeItem(SETUP_JOB_KEY);
      sessionStorage.removeItem(NEW_COMPANY_JOB_KEY);
      sessionStorage.removeItem(PASSWORD_CHANGED_KEY);
      sessionStorage.removeItem(PENDING_COMPANY_KEY);
    } catch {
      /* ignore */
    }
  }
  listeners.forEach((l) => l());
}

// Refresh the classic cookies on every load: they are session cookies, the web session is not.
{
  const current = read();
  if (current) writeClassicCookies(current);
}

/** Sign out. `endedByEngine`: the engine stopped accepting the session, the user did not ask for it. */
export function signOut(opts: { endedByEngine?: boolean } = {}): void {
  setSession(null, opts);
}

/** True when signed out because the engine ended the session, so signing in should return to the same page. */
export function sessionEndedByEngine(): boolean {
  return endedByEngine;
}

/** Listen for sign-in / sign-out. Returns an unsubscribe function. */
export function subscribeSession(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useSession(): Session | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => null,
  );
}

export const DEMO_SESSION: Session = {
  mode: 'demo',
  token: 'demo',
  organizationId: 'demo-org',
  email: 'alex.morgan@example.com',
};
