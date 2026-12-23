/**
 * The company joined by setting a new password on an invitation. The sign-in that follows (maybe after a two-step
 * code) opens the account's default company, so this tab remembers which one to open instead.
 */
import type { Session } from './session';

const KEY = 'evenbooks.invited-company';
const MAX_AGE_MS = 15 * 60 * 1000;

export function rememberInvitedCompany(organizationId: string, email: string, now = Date.now()): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ organizationId, email: email.toLowerCase(), at: now }));
  } catch {
    /* ignore: the sign-in then opens the default company */
  }
}

/** `session` on the joined company, when it is the invited person's. Used once. */
export function openInvitedCompany(session: Session, now = Date.now()): Session {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return session;
    const joined = JSON.parse(raw) as { organizationId: string; email: string; at: number };
    if (session.mode !== 'api' || session.email.toLowerCase() !== joined.email) return session;
    sessionStorage.removeItem(KEY);
    if (now - joined.at > MAX_AGE_MS || !joined.organizationId) return session;
    // The tenant id belongs to the default company.
    const { tenantId: _tenantId, ...rest } = session;
    return { ...rest, organizationId: joined.organizationId };
  } catch {
    return session;
  }
}
