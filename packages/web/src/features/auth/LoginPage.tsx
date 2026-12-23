import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { KeyRound } from 'lucide-react';
import { Logo } from '@/components/brand/Logo';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { authMeta } from '@/data/engine/onboarding';
import { ApiError } from '@/lib/api/errors';
import { signInWithPasskey } from '@/lib/auth/passkey-api';
import { openInvitedCompany } from '@/lib/auth/invited-company';
import { returnPath } from '@/lib/auth/return-path';
import { DEMO_SESSION, setSession, startSampleData, type Session } from '@/lib/auth/session';
import { signin, SigninError } from '@/lib/auth/signin';
import { saveChallenge, takeSigninNotice } from '@/lib/auth/two-step';
import { browserSupportsWebAuthn, passkeyCancelled, PASSKEY_TEXT } from '@/lib/auth/webauthn';
import { GoogleSigninButton, GoogleSigninError } from './GoogleSignin';

export const loginSchema = z.object({
  email: z.string().trim().min(1, 'Enter your email').email('Enter a valid email'),
  password: z.string().min(1, 'Enter your password'),
});
type LoginValues = z.infer<typeof loginSchema>;

const SIGNED_IN_ELSEWHERE =
  'You are signed in in another tab. Reload this page to open your company, or sign out there to explore sample data.';

/** What a failed passkey sign-in shows (design/m8-g36-g37-passkeys-google.md §5); null shows nothing. */
export function passkeySigninMessage(e: unknown): string | null {
  if (passkeyCancelled(e)) return null;
  if (e instanceof ApiError) {
    if (e.status === 429) return 'Too many attempts. Wait a few minutes, then try again.';
    if (e.codes.includes('WEBAUTHN_VERIFICATION_FAILED')) return PASSKEY_TEXT.notRegistered;
    if (e.codes.some((c) => c === 'WEBAUTHN_CHALLENGE_INVALID' || c === 'TWO_FACTOR_CHALLENGE_INVALID')) {
      return PASSKEY_TEXT.tooSlow;
    }
    if (e.codes.includes('USER_INACTIVE')) return 'This account is turned off. Ask your company admin.';
    return e.message;
  }
  if (e instanceof DOMException) return PASSKEY_TEXT.browserFailed;
  return 'Could not reach the server.';
}

export function LoginPage() {
  const navigate = useNavigate();
  const search = useSearch({ from: '/login' });
  const [serverError, setServerError] = useState<string | null>(null);
  // Why the user landed here (signed out elsewhere, sign-in timed out, company now requires two-step); shown once.
  const [notice] = useState(() => takeSigninNotice());
  // Passkeys (G36): offered only where the browser can use them.
  const [passkeys] = useState(() => browserSupportsWebAuthn());
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  // Same query (and cache key) as the sign-up page: offer "Create company" only when the engine allows sign-up, if only for some emails.
  const meta = useQuery({ queryKey: ['auth-meta'], queryFn: authMeta, staleTime: 60_000 });
  const signupOpen = meta.data ? !meta.data.signupDisabled || meta.data.signupHasExceptions : false;
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  // Re-check at navigation time too: never trust the query string (open-redirect guard).
  const goNext = (session: Session) => void navigate({ to: returnPath(search.redirect, session) });

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      const outcome = await signin(values.email, values.password);
      if (outcome.kind === 'challenge') {
        // Second step (M8b): no session yet, only the short-lived challenge for the code or setup page.
        saveChallenge(outcome.challenge);
        void navigate({
          to: outcome.challenge.purpose === 'setup' ? '/login/setup' : '/login/verify',
          search: search.redirect ? { redirect: search.redirect } : {},
        });
        return;
      }
      const session = openInvitedCompany(outcome.session);
      setSession(session);
      goNext(session);
    } catch (e) {
      setServerError(e instanceof SigninError ? e.message : 'Could not reach the server.');
    }
  });

  const onPasskey = async () => {
    setServerError(null);
    setPasskeyBusy(true);
    try {
      // The passkey counts as both steps (it needs a PIN or biometric), so this always ends in a session.
      const session = openInvitedCompany(await signInWithPasskey());
      setSession(session);
      goNext(session);
    } catch (e) {
      setServerError(passkeySigninMessage(e));
    } finally {
      setPasskeyBusy(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex justify-center text-2xl text-primary">
          <Logo />
        </div>
        <div className="rounded-lg border border-border bg-surface p-7 shadow-md">
          <h1 className="text-xl font-semibold">Sign in</h1>
          <p className="mt-1 text-sm text-muted">One account for all your companies.</p>
          {notice ? (
            <p role="status" className="mt-4 rounded-sm bg-info-soft px-3 py-2 text-sm">
              {notice}
            </p>
          ) : null}
          <GoogleSigninError code={search.error} />
          <form className="mt-5 space-y-4" onSubmit={onSubmit} noValidate>
            <div>
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="username"
                aria-invalid={Boolean(errors.email)}
                aria-describedby={errors.email ? 'email-error' : undefined}
                {...register('email')}
              />
              {errors.email ? (
                <p id="email-error" className="mt-1 text-xs text-danger">
                  {errors.email.message}
                </p>
              ) : null}
            </div>
            <div>
              <div className="flex items-baseline justify-between">
                <Label htmlFor="password">Password</Label>
                <Link to="/forgot-password" className="text-xs font-medium text-primary hover:underline">
                  Forgot password?
                </Link>
              </div>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                aria-invalid={Boolean(errors.password)}
                aria-describedby={errors.password ? 'password-error' : undefined}
                {...register('password')}
              />
              {errors.password ? (
                <p id="password-error" className="mt-1 text-xs text-danger">
                  {errors.password.message}
                </p>
              ) : null}
            </div>
            {serverError ? (
              <p role="alert" className="rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
                {serverError}
              </p>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full"
              disabled={isSubmitting || passkeyBusy}
            >
              {isSubmitting ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
          {signupOpen ? (
            <p className="mt-4 text-center text-sm text-muted">
              New business?{' '}
              <Link to="/signup" className="font-medium text-primary hover:underline">
                Create company
              </Link>
            </p>
          ) : null}
          <div className="my-5 flex items-center gap-3 text-xs text-subtle">
            <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
          </div>
          {/* Secondary ways in (design §3.1): a passkey, then Google, below the divider. */}
          {passkeys ? (
            <Button
              variant="secondary"
              size="lg"
              className="mb-3 w-full"
              disabled={isSubmitting || passkeyBusy}
              onClick={() => void onPasskey()}
            >
              <KeyRound aria-hidden />
              {passkeyBusy ? 'Waiting for your passkey…' : 'Sign in with a passkey'}
            </Button>
          ) : null}
          <GoogleSigninButton className="mb-3" returnTo={search.redirect} />
          <Button
            variant="secondary"
            size="lg"
            className="w-full"
            onClick={() => {
              if (startSampleData()) goNext(DEMO_SESSION);
              else setServerError(SIGNED_IN_ELSEWHERE);
            }}
          >
            Explore with sample data
          </Button>
          <p className="mt-2 text-center text-xs text-subtle">
            No server needed. Nothing you enter is saved.
          </p>
        </div>
      </div>
    </div>
  );
}
