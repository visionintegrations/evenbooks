import { safeRedirect } from '@/lib/safe-redirect';
import { lastUser, sameUser, type Session } from './session';

const INVITE_PATH = /^\/auth\/invite\/[^/?#]+\/accept$/;

/** `redirect` when it is an invitation page of this site, else null. */
export function inviteReturnPath(redirect: unknown): string | null {
  const path = safeRedirect(redirect);
  return INVITE_PATH.test(path) ? path : null;
}

export const invitePath = (token: string): string => `/auth/invite/${encodeURIComponent(token)}/accept`;

/**
 * Where a finished sign-in goes. The `?redirect=` page may belong to whoever was signed in here before, so only that
 * same person returns to it; anyone else starts at Home. With nobody before them it is a link they opened.
 * An invitation is the exception: it was mailed to whoever signs in to accept it, and the page checks who that is.
 */
export function returnPath(redirect: unknown, session: Session): string {
  const invite = inviteReturnPath(redirect);
  if (invite) return invite;
  const last = lastUser();
  return safeRedirect(last && !sameUser(last, session) ? undefined : redirect);
}
