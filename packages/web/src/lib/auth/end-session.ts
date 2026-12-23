import { getSession, signOut } from './session';
import { NOTICES, setSigninNotice } from './two-step';

/**
 * The engine no longer accepts this session: sign out and leave the reason for the sign-in page. Does nothing when
 * the session is already gone, so the first reason stays.
 */
export function endSession(notice: string = NOTICES.sessionExpired): void {
  if (getSession()?.mode !== 'api') return;
  setSigninNotice(notice);
  signOut({ endedByEngine: true });
}
