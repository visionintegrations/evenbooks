import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { acceptInvite, checkInvite, claimInvite, joinInvite } from '@/data/engine/onboarding';
import { useNoIndex } from '@/features/portal/public-layout';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { openInvitedCompany, rememberInvitedCompany } from '@/lib/auth/invited-company';
import { invitePath } from '@/lib/auth/return-path';
import { getSession, signOut, useSession } from '@/lib/auth/session';
import { signin } from '@/lib/auth/signin';
import { switchCompany } from '@/lib/auth/switch-company';
import { clearChallenge, setSigninNotice } from '@/lib/auth/two-step';
import { continueAfterSignin } from './after-signin';
import { AuthCard, describedBy, ErrorBanner, FormField, Spinner } from './auth-layout';
import { acceptInviteSchema, PASSWORD_MIN, type AcceptInviteValues } from './setup-logic';

const INVALID = 'This invitation is no longer valid. Ask the person who invited you to send a new one.';
const isInvalid = (e: unknown) =>
  e instanceof ApiError && (e.codes.includes('INVITE_TOKEN_INVALID') || e.status === 404);
const hasCode = (e: unknown, code: string) => e instanceof ApiError && e.codes.includes(code);

const ALREADY_MEMBER = 'You already belong to this company. Sign in to open it from the company switcher.';
const INVITE_ERRORS: Record<string, string> = {
  INVITE_SIGNIN_REQUIRED: 'This email already has an account. Sign in to accept the invitation.',
  INVITE_OTHER_ACCOUNT: 'This invitation was sent to another account. Sign out, then sign in with that one.',
  INVITE_ACCOUNT_INACTIVE: 'This account is turned off, so it can’t join a company. Ask your administrator.',
  INVITE_PASSWORD_REQUIRED: 'Choose a new password for this account before joining.',
  INVITE_ADMIN_REQUIRED: 'Ask the administrator of this server to help you accept this invitation.',
  INVITE_ALREADY_MEMBER: ALREADY_MEMBER,
};
/** The engine's refusal in our own words; anything else as it is. */
const inviteError = (e: unknown) =>
  (e instanceof ApiError && e.codes.map((c) => INVITE_ERRORS[c]).find(Boolean)) || errorMessage(e);
/** After these the invitation offers another way in, so it is checked again. */
const CHANGED = ['INVITE_SIGNIN_REQUIRED', 'INVITE_PASSWORD_REQUIRED', 'INVITE_ADMIN_REQUIRED'];

const passwordSchema = acceptInviteSchema.pick({ password: true });
const linkClass = 'font-medium text-primary hover:underline';
const toSignin = (
  <Link to="/login" className={linkClass}>
    Go to sign in
  </Link>
);

const alreadyMember = (
  <>
    You already belong to this company. Open it from the company switcher.{' '}
    <Link to="/dashboard" className={linkClass}>
      Go to Home
    </Link>
  </>
);

/** `/auth/invite/$token/accept`: the link from the invitation email. */
export function AcceptInvitePage() {
  useNoIndex();
  const { token } = useParams({ strict: false }) as { token: string };
  const navigate = useNavigate();
  const invite = useQuery({ queryKey: ['invite-check', token], queryFn: () => checkInvite(token) });
  const [serverError, setServerError] = useState<ReactNode>(null);
  const [gone, setGone] = useState(false);
  // Accepted: the check is out of date now, so only a spinner until the next page opens.
  const [done, setDone] = useState(false);
  const signedIn = useSession();
  // A sample-data session has no account to join with.
  const session = signedIn?.mode === 'api' ? signedIn : null;

  const refused = (e: unknown) => {
    if (isInvalid(e)) return setGone(true);
    // Signed in already: the company switcher is right there.
    setServerError(
      hasCode(e, 'INVITE_ALREADY_MEMBER') && getSession()?.mode === 'api' ? alreadyMember : inviteError(e),
    );
    if (CHANGED.some((code) => hasCode(e, code))) void invite.refetch();
  };

  /** Signs in with the password just set and goes on: the app, or the second step. */
  const signinAndOpen = async (password: string) => {
    // Someone signed in here (or a saved second step) would get in the way of the new sign-in.
    if (getSession()) {
      signOut();
      clearChallenge();
    }
    try {
      const outcome = await signin(invite.data!.email, password);
      if (outcome.kind === 'session') outcome.session = openInvitedCompany(outcome.session);
      await navigate({ to: continueAfterSignin(outcome) });
    } catch {
      await navigate({ to: '/login' });
    }
  };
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
      if (e instanceof ApiError && Object.keys(e.fieldErrors).length) {
        for (const f of ['firstName', 'lastName', 'password'] as const) {
          const message = e.fieldErrors[f];
          if (message) setError(f, { message });
        }
      } else refused(e);
      return;
    }
    setDone(true);
    // Sign in as the new member. A two-step challenge goes on to the code (or setup) page, as from the sign-in
    // page; any other sign-in problem continues on the sign-in page.
    await signinAndOpen(values.password);
  });

  const onJoin = async () => {
    setServerError(null);
    try {
      const organizationId = await joinInvite(token);
      setDone(true);
      // The switch drops everything cached for the company that was open.
      switchCompany(organizationId);
      await navigate({ to: '/dashboard' });
    } catch (e) {
      refused(e);
    }
  };

  const onClaim = async (password: string) => {
    setServerError(null);
    let organizationId: string;
    try {
      organizationId = await claimInvite(token, password);
    } catch (e) {
      refused(e);
      return;
    }
    setDone(true);
    rememberInvitedCompany(organizationId, invite.data!.email);
    setSigninNotice('Your new password is saved. Sign in with it to open your new company.');
    await signinAndOpen(password);
  };

  /** To the sign-in page and back here. */
  const toSigninAndBack = () => {
    signOut();
    void navigate({ to: '/login', search: { redirect: invitePath(token) } });
  };

  /** A new password needs no sign-in, so signing out leaves the form on this page. */
  const signOutAndStay = () => {
    setServerError(null);
    signOut();
  };

  if (done) {
    return (
      <AuthCard title="Join a company">
        <Spinner label="Opening your company…" />
      </AuthCard>
    );
  }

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

  const { email, organizationName, acceptMode } = invite.data;
  const company = organizationName || 'the company';
  const title = `Join ${company}`;
  const intro = `You were invited to join ${company} as ${email}.`;
  const banner = serverError ? <ErrorBanner>{serverError}</ErrorBanner> : null;
  const otherAccount = session && session.email.toLowerCase() !== email.toLowerCase();

  const message = (text: ReactNode) => (
    <AuthCard title={title} intro={intro} footer={toSignin}>
      <p className="text-sm">{text}</p>
    </AuthCard>
  );

  if (acceptMode === 'contact_admin') {
    return message('Ask the administrator of this server to help you accept this invitation.');
  }
  if (acceptMode === 'confirm_email') {
    return message(
      <>
        The account this invitation is for now uses another email address.{' '}
        <Link to="/forgot-password" className={linkClass}>
          Reset its password
        </Link>{' '}
        with that address, then open the invitation link again.
      </>,
    );
  }

  if ((acceptMode === 'join' || acceptMode === 'set_password') && otherAccount) {
    return (
      <AuthCard title={title} intro={intro}>
        <p className="text-sm">
          You are signed in as {session.email || 'someone else'}, not as {email}.
        </p>
        {banner}
        <Button
          variant="primary"
          size="lg"
          className="mt-4 w-full"
          onClick={acceptMode === 'set_password' ? signOutAndStay : toSigninAndBack}
        >
          Sign out and continue
        </Button>
        {acceptMode === 'join' ? (
          // The account's email may have changed since the invitation; the engine decides.
          <JoinButton
            variant="secondary"
            label={`This invitation is mine, join as ${session.email || 'this account'}`}
            onJoin={onJoin}
          />
        ) : null}
      </AuthCard>
    );
  }

  if (acceptMode === 'join') {
    return (
      <AuthCard title={title} intro={intro}>
        <p className="text-sm">
          {session
            ? `You are signed in as ${session.email}.`
            : 'You already have an account. Sign in with it, then join.'}
        </p>
        {banner ? <div className="mt-3">{banner}</div> : null}
        {session ? (
          <JoinButton label={`Join ${company}`} onJoin={onJoin} />
        ) : (
          <Button variant="primary" size="lg" className="mt-4 w-full" onClick={toSigninAndBack}>
            Sign in to join {company}
          </Button>
        )}
      </AuthCard>
    );
  }

  if (acceptMode === 'set_password') {
    return (
      <AuthCard title={title} intro={intro} footer={toSignin}>
        <p className="mb-4 text-sm">
          This email already has an account, but it has not been confirmed yet. To join, choose a new password
          for it. It replaces the old one and any Google sign-in.
        </p>
        <NewPasswordForm email={email} banner={banner} onSubmit={onClaim} />
      </AuthCard>
    );
  }

  return (
    <AuthCard title={title} intro={intro}>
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
        {banner}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? 'Joining…' : 'Join company'}
        </Button>
      </form>
    </AuthCard>
  );
}

function JoinButton({
  label,
  onJoin,
  variant = 'primary',
}: {
  label: string;
  onJoin: () => Promise<void>;
  variant?: 'primary' | 'secondary';
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant={variant}
      size={variant === 'primary' ? 'lg' : undefined}
      className={variant === 'primary' ? 'mt-4 w-full' : 'mt-2 w-full'}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void onJoin().finally(() => setBusy(false));
      }}
    >
      {busy ? 'Joining…' : label}
    </Button>
  );
}

function NewPasswordForm({
  email,
  banner,
  onSubmit,
}: {
  email: string;
  banner: ReactNode;
  onSubmit: (password: string) => Promise<void>;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<{ password: string }>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { password: '' },
  });
  return (
    <form className="space-y-4" onSubmit={handleSubmit((v) => onSubmit(v.password))} noValidate>
      <FormField id="invite-email" label="Email">
        <Input id="invite-email" type="email" autoComplete="username" value={email} readOnly aria-readonly />
      </FormField>
      <FormField
        id="password"
        label="New password"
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
      {banner}
      <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting}>
        {isSubmitting ? 'Joining…' : 'Set password and join'}
      </Button>
    </form>
  );
}
