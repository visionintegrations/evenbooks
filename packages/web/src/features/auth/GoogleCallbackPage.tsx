import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { AuthCard, Spinner } from '@/features/onboarding/auth-layout';
import { useNoIndex } from '@/features/portal/public-layout';
import {
  fetchAccountEmail,
  GENERIC_GOOGLE_ERROR,
  googleReturnPath,
  NOT_STARTED_ERROR,
  parseGoogleCallback,
  takeGoogleSigninStarted,
} from '@/lib/auth/google';
import { getSession, setSession, signOut } from '@/lib/auth/session';
import { clearChallenge, saveChallenge } from '@/lib/auth/two-step';

/** The page's own URL as the browser opened it, in case the router has already re-encoded it. */
const initialHash = typeof window === 'undefined' ? '' : window.location.hash;
const initialSearch = typeof window === 'undefined' ? '' : window.location.search;

/**
 * `/auth/google/callback` (G37, design/m8-g36-g37-passkeys-google.md §3.4): where the engine sends the browser after
 * Google. The session or second-step challenge in the fragment is read once and taken out of the address bar and
 * history before anything else runs; then the person is signed in, sent to the second step, or sent back to the
 * sign-in page with an error code it explains.
 */
export function GoogleCallbackPage() {
  useNoIndex();
  const location = useLocation();
  const router = useRouter();
  const navigate = useNavigate();
  const started = useRef(false);
  const [result] = useState(() =>
    parseGoogleCallback(location.hash || initialHash, location.searchStr || initialSearch),
  );
  const pathname = location.pathname;

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Drop the token from the address bar and this history entry first.
    router.history.replace(pathname);

    // Signing in from an invitation goes back to it.
    const invite = googleReturnPath();
    const back = invite ? { redirect: invite } : {};
    const toLogin = (code: string) =>
      void navigate({ to: '/login', search: { error: code, ...back }, replace: true });

    const startedHere = takeGoogleSigninStarted();
    if (result.kind === 'error') {
      toLogin(result.code);
      return;
    }
    // Finish only a sign-in this tab started (in the last 10 minutes); otherwise keep nothing from the URL.
    if (!startedHere) {
      toLogin(NOT_STARTED_ERROR);
      return;
    }
    // Like the sign-in page: whoever was signed in here is signed out before another account signs in.
    if (getSession()) signOut();
    if (result.kind === 'challenge') {
      saveChallenge(result.challenge);
      void navigate({
        to: result.challenge.purpose === 'setup' ? '/login/setup' : '/login/verify',
        search: back,
        replace: true,
      });
      return;
    }
    // A finished sign-in: the session needs the email, which only the account call knows.
    fetchAccountEmail(result.token, result.organizationId)
      .then((email) => {
        clearChallenge();
        setSession({
          mode: 'api',
          token: result.token,
          organizationId: result.organizationId,
          tenantId: result.tenantId,
          userId: result.userId,
          email,
        });
        void navigate({ to: invite ?? '/dashboard', replace: true });
      })
      .catch(() => toLogin(GENERIC_GOOGLE_ERROR));
  }, [result, router, pathname, navigate]);

  return (
    <AuthCard title="Signing in with Google">
      <Spinner label="Finishing your sign-in…" />
    </AuthCard>
  );
}
