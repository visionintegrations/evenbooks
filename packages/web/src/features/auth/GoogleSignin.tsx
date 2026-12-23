/**
 * Google sign-in on the sign-in page (G37, design/m8-g36-g37-passkeys-google.md §3.1). Kept out of `LoginPage.tsx`
 * so the page only places these two pieces.
 */
import { useQuery } from '@tanstack/react-query';
import { buttonVariants } from '@/components/ui/button';
import { authMeta } from '@/data/engine/onboarding';
import { googleErrorMessage, markGoogleSigninStarted } from '@/lib/auth/google';
import { cn } from '@/lib/cn';

/** The engine route that starts the Google round trip (a full page navigation, never fetch). */
export const GOOGLE_START_PATH = '/api/auth/google';

/** "Sign in with Google": only when the engine reports Google on; hidden while that loads or if it fails. */
export function GoogleSigninButton({ className, returnTo }: { className?: string; returnTo?: string }) {
  // Same query key as the sign-in and sign-up pages, so the answer is shared.
  const meta = useQuery({ queryKey: ['auth-meta'], queryFn: authMeta, staleTime: 60_000 });
  if (!meta.data?.googleEnabled) return null;
  return (
    <a
      href={GOOGLE_START_PATH}
      // The callback page finishes only a sign-in this tab started.
      onClick={() => markGoogleSigninStarted(Date.now(), returnTo)}
      className={cn(buttonVariants({ variant: 'secondary', size: 'lg' }), 'w-full', className)}
    >
      Sign in with Google
    </a>
  );
}

/** Why a Google sign-in came back to this page (`/login?error=<code>`), in our own fixed wording. */
export function GoogleSigninError({ code }: { code?: string }) {
  const text = googleErrorMessage(code);
  if (!text) return null;
  return (
    <p role="alert" className="mt-4 rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
      {text}
    </p>
  );
}
