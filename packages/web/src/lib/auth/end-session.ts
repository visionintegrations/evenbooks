import { getSession, isLatestToken, signOut } from './session';
import { NOTICES, setSigninNotice } from './two-step';

/**
 * The engine no longer accepts `token`: sign out and leave the reason for the sign-in page. Does nothing when that
 * session is already gone (the first reason stays) or a newer one replaced it, here or in another tab.
 */
export function endSession(token: string, notice: string = NOTICES.sessionExpired): void {
  if (getSession()?.mode !== 'api' || !isLatestToken(token)) return;
  setSigninNotice(notice);
  signOut({ endedByEngine: true });
}
