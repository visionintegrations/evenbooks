/**
 * Switch company (M8 P9b, G24). The engine accepts any company the user belongs to in the `organization-id`
 * header, so switching keeps the sign-in (token, user) and changes only the session's organization id.
 * `setSession` tells every session listener; `main.tsx` then clears the query cache and the cached abilities,
 * and the account gate checks the new company on the next navigation.
 */
import { getSession, setSession, type Session } from './session';

/** The session for `organizationId`, or null when nothing changes (same company, sample data, no id). */
export function switchedSession(session: Session, organizationId: string): Session | null {
  if (session.mode !== 'api' || !organizationId || organizationId === session.organizationId) return null;
  // The tenant id belongs to the old company; nothing reads it after sign-in.
  const { tenantId: _tenantId, ...rest } = session;
  return { ...rest, organizationId };
}

/** Opens `organizationId` for the signed-in user. Returns false when there was nothing to switch. */
export function switchCompany(organizationId: string): boolean {
  const session = getSession();
  const next = session ? switchedSession(session, organizationId) : null;
  if (!next) return false;
  setSession(next);
  return true;
}
