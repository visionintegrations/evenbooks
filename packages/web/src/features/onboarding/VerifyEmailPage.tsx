import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { getAccount, resendConfirmation } from '@/data/engine/onboarding';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { resetAccountGate } from '@/lib/auth/account-gate';
import { signOut, useSession } from '@/lib/auth/session';
import { AuthCard, ErrorBanner } from './auth-layout';

/** `/verify-email`: signed in, email not confirmed yet. */
export function VerifyEmailPage() {
  const navigate = useNavigate();
  const session = useSession();
  const account = useQuery({ queryKey: ['auth-account'], queryFn: getAccount });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const email = account.data?.email ?? session?.email ?? '';

  const resend = async () => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await resendConfirmation();
      setNotice('We sent a new link. It can take a minute to arrive.');
    } catch (e) {
      if (e instanceof ApiError && e.codes.includes('USER_ALREADY_VERIFIED')) {
        resetAccountGate();
        await navigate({ to: '/dashboard' });
        return;
      }
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Check your inbox">
      <p className="text-sm">
        We sent a link to <strong>{email}</strong>. Open it to confirm your email, then you can set up your
        company.
      </p>
      {notice ? (
        <p role="status" className="mt-4 text-sm text-muted">
          {notice}
        </p>
      ) : null}
      {error ? (
        <div className="mt-4">
          <ErrorBanner>{error}</ErrorBanner>
        </div>
      ) : null}
      <div className="mt-5 flex gap-3">
        <Button variant="primary" onClick={() => void resend()} disabled={busy}>
          {busy ? 'Sending…' : 'Resend email'}
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            signOut();
            void navigate({ to: '/login' });
          }}
        >
          Sign out
        </Button>
      </div>
    </AuthCard>
  );
}
