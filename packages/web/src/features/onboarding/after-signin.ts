import { setSession } from '@/lib/auth/session';
import type { SigninOutcome } from '@/lib/auth/signin';
import { saveChallenge } from '@/lib/auth/two-step';

/**
 * Finishes the sign-in that follows sign-up or an accepted invitation, the same way the sign-in page does (M8b):
 * a session is stored and the app opens (the account gate then picks the next step); a two-step challenge is
 * kept for the code page, or the setup page when the company requires two-step. Returns where to go.
 */
export function continueAfterSignin(outcome: SigninOutcome): '/dashboard' | '/login/verify' | '/login/setup' {
  if (outcome.kind === 'challenge') {
    saveChallenge(outcome.challenge);
    return outcome.challenge.purpose === 'setup' ? '/login/setup' : '/login/verify';
  }
  setSession(outcome.session);
  return '/dashboard';
}
