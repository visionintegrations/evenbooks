import { useEffect, type ReactNode } from 'react';
import { useRouter } from '@tanstack/react-router';
import { sessionEndedByEngine, useSession } from '@/lib/auth/session';

/**
 * Wraps the signed-in layouts. The route guards run only on navigation, so when the session goes away while a
 * screen is open (an expired token, a revoked session) this takes the screen down at once and opens the sign-in
 * page. If the engine ended the session, signing in again comes back to the same page.
 */
export function RequireSession({ children }: { children: ReactNode }) {
  const signedIn = useSession() !== null;
  const router = useRouter();
  useEffect(() => {
    if (signedIn) return;
    const here = router.latestLocation;
    if (here.pathname === '/login') return; // already on the way there
    void router.navigate({
      to: '/login',
      search: sessionEndedByEngine() ? { redirect: here.href } : {},
      replace: true,
      // The form is already gone, so there is nothing left to ask about unsaved changes.
      ignoreBlocker: true,
    });
  }, [signedIn, router]);
  return signedIn ? <>{children}</> : null;
}
