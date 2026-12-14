import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { authMeta, signup } from '@/data/engine/onboarding';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { signin } from '@/lib/auth/signin';
import { continueAfterSignin } from './after-signin';
import { AuthCard, describedBy, ErrorBanner, FormField, Spinner } from './auth-layout';
import { PASSWORD_MIN, signupSchema, type SignupValues } from './setup-logic';

const FIELDS = ['firstName', 'lastName', 'email', 'password'] as const;

export function SignupPage() {
  const navigate = useNavigate();
  const meta = useQuery({ queryKey: ['auth-meta'], queryFn: authMeta, staleTime: 60_000 });
  const [serverError, setServerError] = useState<string | null>(null);
  const [emailTaken, setEmailTaken] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<SignupValues>({
    resolver: zodResolver(signupSchema),
    defaultValues: { firstName: '', lastName: '', email: '', password: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    setEmailTaken(false);
    try {
      await signup(values);
    } catch (e) {
      if (e instanceof ApiError) {
        let onField = false;
        for (const f of FIELDS) {
          const message = e.fieldErrors[f];
          if (message) {
            setError(f, { message });
            onField = true;
          }
        }
        setEmailTaken(e.codes.includes('EMAIL_EXISTS'));
        if (!onField) setServerError(e.message);
      } else setServerError(errorMessage(e));
      return;
    }
    // The account exists now. Sign in with it; the account gate then sends the user to set up the company.
    // A two-step challenge goes on to the code (or setup) page, as from the sign-in page; any other sign-in
    // problem continues on the sign-in page.
    try {
      const to = continueAfterSignin(await signin(values.email.trim(), values.password));
      await navigate({ to });
    } catch {
      await navigate({ to: '/login' });
    }
  });

  const footer = (
    <>
      Already have an account?{' '}
      <Link to="/login" className="font-medium text-primary hover:underline">
        Sign in
      </Link>
    </>
  );

  if (meta.isPending) {
    return (
      <AuthCard title="Create your account" footer={footer}>
        <Spinner label="Loading…" />
      </AuthCard>
    );
  }

  if (meta.data?.signupDisabled) {
    return (
      <AuthCard title="Create your account" footer={footer}>
        <p className="text-sm">
          New accounts are turned off on this server. Ask your administrator for an invitation.
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Create your account" intro="Start keeping your books in a few minutes." footer={footer}>
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        <div className="grid grid-cols-2 gap-3">
          <FormField id="firstName" label="First name" error={errors.firstName?.message}>
            <Input
              id="firstName"
              autoComplete="given-name"
              {...describedBy('firstName', errors.firstName?.message)}
              {...register('firstName')}
            />
          </FormField>
          <FormField id="lastName" label="Last name" error={errors.lastName?.message}>
            <Input
              id="lastName"
              autoComplete="family-name"
              {...describedBy('lastName', errors.lastName?.message)}
              {...register('lastName')}
            />
          </FormField>
        </div>
        <FormField id="email" label="Email" error={errors.email?.message}>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            {...describedBy('email', errors.email?.message)}
            {...register('email')}
          />
        </FormField>
        {emailTaken ? (
          <p className="-mt-2 text-xs">
            <Link to="/login" className="font-medium text-primary hover:underline">
              Sign in
            </Link>{' '}
            or{' '}
            <Link to="/forgot-password" className="font-medium text-primary hover:underline">
              reset your password
            </Link>
          </p>
        ) : null}
        <FormField
          id="password"
          label="Password"
          error={errors.password?.message}
          hint={`At least ${PASSWORD_MIN} characters`}
        >
          <div className="relative">
            <Input
              id="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              className="pr-9"
              {...describedBy('password', errors.password?.message, true)}
              {...register('password')}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute top-0.5 right-0.5"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? <EyeOff /> : <Eye />}
            </Button>
          </div>
        </FormField>
        {serverError ? <ErrorBanner>{serverError}</ErrorBanner> : null}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
    </AuthCard>
  );
}
