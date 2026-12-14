import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { acceptInvite, checkInvite } from '@/data/engine/onboarding';
import { useNoIndex } from '@/features/portal/public-layout';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { getSession } from '@/lib/auth/session';
import { signin } from '@/lib/auth/signin';
import { clearChallenge } from '@/lib/auth/two-step';
import { continueAfterSignin } from './after-signin';
import { AuthCard, describedBy, ErrorBanner, FormField, Spinner } from './auth-layout';
import { acceptInviteSchema, PASSWORD_MIN, type AcceptInviteValues } from './setup-logic';

const INVALID = 'This invitation is no longer valid. Ask the person who invited you to send a new one.';
const isInvalid = (e: unknown) =>
  e instanceof ApiError && (e.codes.includes('INVITE_TOKEN_INVALID') || e.status === 404);

/** `/auth/invite/$token/accept`: the link from the invitation email. */
export function AcceptInvitePage() {
  useNoIndex();
  const { token } = useParams({ strict: false }) as { token: string };
  const navigate = useNavigate();
  const invite = useQuery({ queryKey: ['invite-check', token], queryFn: () => checkInvite(token) });
  const [serverError, setServerError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<AcceptInviteValues>({
    resolver: zodResolver(acceptInviteSchema),
    defaultValues: { firstName: '', lastName: '', password: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await acceptInvite(token, values);
    } catch (e) {
      if (isInvalid(e)) setGone(true);
      else if (e instanceof ApiError && Object.keys(e.fieldErrors).length) {
        for (const f of ['firstName', 'lastName', 'password'] as const) {
          const message = e.fieldErrors[f];
          if (message) setError(f, { message });
        }
      } else setServerError(errorMessage(e));
      return;
    }
    // Joined. Someone already signed in may still have an old pending two-step challenge saved in this tab; drop
    // it so the sign-in below starts clean (a new challenge, if any, is saved again by continueAfterSignin).
    if (getSession()) clearChallenge();
    // Sign in as the new member.
    // A two-step challenge goes on to the code (or setup) page, as from the sign-in page; any other sign-in
    // problem continues on the sign-in page.
    try {
      const to = continueAfterSignin(await signin(invite.data!.email, values.password));
      await navigate({ to });
    } catch {
      await navigate({ to: '/login' });
    }
  });

  if (invite.isPending) {
    return (
      <AuthCard title="Join a company">
        <Spinner label="Checking your invitation…" />
      </AuthCard>
    );
  }

  if (gone || (invite.isError && isInvalid(invite.error))) {
    return (
      <AuthCard
        title="Invitation not valid"
        footer={
          <Link to="/login" className="font-medium text-primary hover:underline">
            Go to sign in
          </Link>
        }
      >
        <p role="alert" className="text-sm">
          {INVALID}
        </p>
      </AuthCard>
    );
  }

  if (invite.isError) {
    return (
      <AuthCard title="Join a company">
        <ErrorBanner>{errorMessage(invite.error)}</ErrorBanner>
        <Button variant="secondary" className="mt-4" onClick={() => void invite.refetch()}>
          Try again
        </Button>
      </AuthCard>
    );
  }

  const { email, organizationName } = invite.data;
  const company = organizationName || 'the company';
  return (
    <AuthCard title={`Join ${company}`} intro={`You were invited to join ${company} as ${email}.`}>
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        <FormField id="invite-email" label="Email">
          <Input id="invite-email" type="email" value={email} readOnly aria-readonly />
        </FormField>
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
        <FormField
          id="password"
          label="Password"
          error={errors.password?.message}
          hint={`At least ${PASSWORD_MIN} characters`}
        >
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            {...describedBy('password', errors.password?.message, true)}
            {...register('password')}
          />
        </FormField>
        {serverError ? <ErrorBanner>{serverError}</ErrorBanner> : null}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? 'Joining…' : 'Join company'}
        </Button>
      </form>
    </AuthCard>
  );
}
