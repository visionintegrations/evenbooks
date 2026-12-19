import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useRouter } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { confirmEmail } from '@/data/engine/onboarding';
import { useNoIndex } from '@/features/portal/public-layout';
import { errorMessage } from '@/lib/api/errors';
import { resetAccountGate } from '@/lib/auth/account-gate';
import { useSession } from '@/lib/auth/session';
import { AuthCard, ErrorBanner, Spinner } from './auth-layout';

/**
 * Reads `token` and `email` from a raw query string. Links mailed by older versions carry the email unencoded,
 * so a `+` in the address must survive: decode with `decodeURIComponent` only (URLSearchParams would turn `+`
 * into a space).
 */
export function readConfirmationLink(search: string): { token: string; email: string } {
  const out: Record<string, string> = {};
  for (const part of search.replace(/^\?/, '').split('&')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const key = part.slice(0, eq);
    let value = part.slice(eq + 1);
    try {
      value = decodeURIComponent(value);
    } catch {
      /* keep the raw text */
    }
    if (!(key in out)) out[key] = value;
  }
  return { token: out.token ?? '', email: out.email ?? '' };
}

/** The raw query string of the page as the browser opened it (before the router re-encodes it). */
const initialSearch = typeof window === 'undefined' ? '' : window.location.search;

/** `/auth/email_confirmation?token&email`: the link from the confirmation email. Confirms on load. */
export function ConfirmEmailPage() {
  useNoIndex();
  const location = useLocation();
  const router = useRouter();
  const session = useSession();
  const started = useRef(false);
  const [state, setState] = useState<'working' | 'done' | 'error'>('working');
  const [error, setError] = useState<string | null>(null);

  // The router keeps the query text it was given; fall back to the page's own URL when it has re-encoded it.
  // Read once: the token and email are taken out of the address bar after the request (below).
  const [{ token, email }] = useState(() => readConfirmationLink(location.searchStr || initialSearch));
  const pathname = location.pathname;

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!token || !email) {
      setError('This confirmation link is incomplete. Open the link from the email again.');
      setState('error');
      return;
    }
    // Once the link has been used, drop the token and email from the URL (history, bookmarks, Referer).
    const clearLink = () => router.history.replace(pathname);
    confirmEmail(email, token)
      .then(() => {
        clearLink();
        resetAccountGate();
        setState('done');
      })
      .catch((e: unknown) => {
        clearLink();
        setError(errorMessage(e));
        setState('error');
      });
  }, [token, email, router, pathname]);

  if (state === 'working') {
    return (
      <AuthCard title="Confirm your email">
        <Spinner label="Confirming your email…" />
      </AuthCard>
    );
  }

  if (state === 'done') {
    return (
      <AuthCard title="Email confirmed">
        <p role="status" className="text-sm">
          Thanks. {email} is confirmed.
        </p>
        <Button asChild variant="primary" size="lg" className="mt-5 w-full">
          <Link to="/dashboard">Continue</Link>
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Confirm your email">
      <ErrorBanner>{error}</ErrorBanner>
      <p className="mt-4 text-sm">
        {session ? (
          <Link to="/verify-email" className="font-medium text-primary hover:underline">
            Send a new link
          </Link>
        ) : (
          <Link to="/login" className="font-medium text-primary hover:underline">
            Sign in to send a new link
          </Link>
        )}
      </p>
    </AuthCard>
  );
}
