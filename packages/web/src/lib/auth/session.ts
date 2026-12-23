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
/** Who was signed in last in this tab (sessionStorage), so a return path is not handed to someone else. */
const LAST_USER_KEY = 'evenbooks.last-user';
const listeners = new Set<() => void>();
let cached: Session | null | undefined;
let endedByEngine = false;

/** The session in localStorage, which every tab shares; null when there is none or it can't be read. */
function readStored(): Session | null {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Session) : null;
    const known = parsed?.mode === 'api' || parsed?.mode === 'demo';
    return parsed && known && parsed.token && parsed.organizationId ? parsed : null;
  } catch {
    return null;
  }
}

function read(): Session | null {
  if (cached === undefined) cached = readStored();
  return cached;
}

/** True when both belong to the same person (or both are sample data), whatever the token or company. */
export function sameUser(a: Session, b: Session): boolean {
  if (a.mode !== b.mode) return false;
  if (a.userId != null && b.userId != null) return a.userId === b.userId;
  return a.email !== '' && a.email.toLowerCase() === b.email.toLowerCase();
}

/** Drops what this tab kept for the person who was signed in, and remembers who it was for `returnPath`. */
function forgetUser(previous: Session, next: Session | null): void {
  try {
    sessionStorage.removeItem(PENDING_COMPANY_KEY);
    if (next) return;
    sessionStorage.removeItem(SETUP_JOB_KEY);
    sessionStorage.removeItem(NEW_COMPANY_JOB_KEY);
    sessionStorage.removeItem(PASSWORD_CHANGED_KEY);
    // Sample data has no person or company behind it, so its paths are free for anyone.
    if (previous.mode === 'api') {
      const { userId, email } = previous;
      sessionStorage.setItem(LAST_USER_KEY, JSON.stringify({ userId, email }));
    }
  } catch {
    /* ignore */
  }
}

/** Who was signed in last in this tab, when someone was. */
export function lastUser(): Session | null {
  try {
    const raw = sessionStorage.getItem(LAST_USER_KEY);
    const user = raw ? (JSON.parse(raw) as Pick<Session, 'userId' | 'email'>) : null;
    return user && typeof user.email === 'string'
      ? { mode: 'api', token: '', organizationId: '', userId: user.userId, email: user.email }
      : null;
  } catch {
    return null;
  }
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
  // Sign-out, or signing in as someone else, must not leave the last person's pending work behind.
  if (previous && (!session || !sameUser(previous, session))) forgetUser(previous, session);
  listeners.forEach((l) => l());
}

/**
 * Brings this tab in line with the session another tab stored. It only reads storage, so tabs never answer each
 * other's changes.
 *
 * - Signed out there, or someone else signed in: this tab follows and tells its listeners (cached data goes).
 * - Same user: only the new token is taken, quietly. This tab stays on its own company and keeps unsaved work.
 * - Already signed out here: nothing changes; the page (a sign-in, recovery codes) stays as it is.
 */
export function syncSession(): void {
  const previous = read();
  if (!previous) return;
  const stored = readStored();
  if (stored && sameUser(previous, stored)) {
    if (stored.token !== previous.token) cached = { ...previous, token: stored.token };
    return;
  }
  cached = stored;
  endedByEngine = false;
  forgetUser(previous, stored);
  listeners.forEach((l) => l());
}

if (typeof window !== 'undefined') {
  // `key` is null when the whole storage was cleared.
  window.addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === null) syncSession();
  });
  // A page restored from the back/forward cache missed the events while it was away.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) syncSession();
  });
}

/**
 * True when `token` is this tab's session and no other tab has stored a newer one. When another tab has, this tab
 * takes that session over instead.
 */
export function isLatestToken(token: string): boolean {
  if (read()?.token !== token) return false;
  const stored = readStored();
  if (!stored || stored.token === token) return true;
  syncSession();
  return false;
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

/** "Explore with sample data". False, changing nothing, when another tab stored a real sign-in meanwhile. */
export function startSampleData(): boolean {
  if (readStored()?.mode === 'api') return false;
  setSession(DEMO_SESSION);
  return true;
}
