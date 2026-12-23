import { safeRedirect } from '@/lib/safe-redirect';
import { lastUser, sameUser, type Session } from './session';

/**
 * Where a finished sign-in goes. The `?redirect=` page may belong to whoever was signed in here before, so only that
 * same person returns to it; anyone else starts at Home. With nobody before them it is a link they opened.
 */
export function returnPath(redirect: unknown, session: Session): string {
  const last = lastUser();
  return safeRedirect(last && !sameUser(last, session) ? undefined : redirect);
}
