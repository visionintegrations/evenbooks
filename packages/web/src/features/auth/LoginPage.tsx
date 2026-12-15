import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Logo } from '@/components/brand/Logo';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { authMeta } from '@/data/engine/onboarding';
import { DEMO_SESSION, setSession } from '@/lib/auth/session';
import { signin, SigninError } from '@/lib/auth/signin';
import { saveChallenge, takeSigninNotice } from '@/lib/auth/two-step';
import { safeRedirect } from '@/lib/safe-redirect';
import { GoogleSigninButton, GoogleSigninError } from './GoogleSignin';

export const loginSchema = z.object({
  email: z.string().trim().min(1, 'Enter your email').email('Enter a valid email'),
  password: z.string().min(1, 'Enter your password'),
});
type LoginValues = z.infer<typeof loginSchema>;

export function LoginPage() {
  const navigate = useNavigate();
  const search = useSearch({ from: '/login' });
  const [serverError, setServerError] = useState<string | null>(null);
  // Why the user landed here (signed out elsewhere, sign-in timed out, company now requires two-step); shown once.
  const [notice] = useState(() => takeSigninNotice());
  // Same query (and cache key) as the sign-up page: offer "Create an account" only when the engine allows sign-up.
  const meta = useQuery({ queryKey: ['auth-meta'], queryFn: authMeta, staleTime: 60_000 });
  const signupOpen = meta.data ? !meta.data.signupDisabled : false;
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  // Re-check at navigation time too: never trust the query string (open-redirect guard).
  const goNext = () => void navigate({ to: safeRedirect(search.redirect) });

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
      setSession(outcome.session);
      goNext();
    } catch (e) {
      setServerError(e instanceof SigninError ? e.message : 'Could not reach the server.');
    }
  });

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
            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
          {signupOpen ? (
            <p className="mt-4 text-center text-sm text-muted">
              New here?{' '}
              <Link to="/signup" className="font-medium text-primary hover:underline">
                Create an account
              </Link>
            </p>
          ) : null}
          <div className="my-5 flex items-center gap-3 text-xs text-subtle">
            <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
          </div>
          <GoogleSigninButton className="mb-3" />
          <Button
            variant="secondary"
            size="lg"
            className="w-full"
            onClick={() => {
              setSession(DEMO_SESSION);
              goNext();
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
