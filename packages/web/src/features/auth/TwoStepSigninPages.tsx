import { useAppName } from '@/lib/app-name';
/**
 * The second step of signing in (M8b, design/m8-security-mfa.md §2.3 and §2.8):
 * - `/login/verify`: a passkey (G36) when the engine offers one, a code from the authenticator app, or a recovery
 *   code instead.
 * - `/login/setup`: the company requires two-step and this person has none yet; set it up to finish signing in.
 * The pending challenge comes from the password step (`saveChallenge`); without one, or once it has expired, both
 * pages go back to `/login` with a message.
 */
import { useEffect, useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { KeyRound } from 'lucide-react';
import { Logo } from '@/components/brand/Logo';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { withAccountEmail } from '@/lib/auth/google';
import { openInvitedCompany } from '@/lib/auth/invited-company';
import { inviteReturnPath, returnPath } from '@/lib/auth/return-path';
import { setSession, type Session } from '@/lib/auth/session';
import {
  challengeExpired,
  clearChallenge,
  isCompleteCode,
  loadChallenge,
  NOTICES,
  normalizeRecoveryCode,
  setSigninNotice,
  setupReducer,
  type SigninChallenge,
} from '@/lib/auth/two-step';
import {
  completeSignin,
  confirmSigninSetup,
  getTwoStepStatus,
  startSigninSetup,
  type SecondFactor,
} from '@/lib/auth/two-step-api';
import { completeSigninWithPasskey } from '@/lib/auth/passkey-api';
import { browserSupportsWebAuthn, passkeyCancelled, PASSKEY_TEXT } from '@/lib/auth/webauthn';
import { AuthenticatorSetup, CodeField, RecoveryCodesPanel } from '@/features/security/two-step-parts';
import { AppName } from '@/components/brand/AppName';

/** Codes that mean "this sign-in is over, start again". */
const RESTART_CODES = ['TWO_FACTOR_CHALLENGE_INVALID'];

function AuthCard({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-[460px]">
        <div className="mb-6 flex justify-center text-2xl text-primary">
          <Logo />
        </div>
        <div className="rounded-lg border border-border bg-surface p-7 shadow-md">
          <h1 className="text-xl font-semibold">{title}</h1>
          {intro ? <div className="mt-1 text-sm text-muted">{intro}</div> : null}
          <div className="mt-5">{children}</div>
        </div>
      </div>
    </div>
  );
}

/** An invitation being accepted is kept on the way back to sign in. */
function signinSearch(redirect?: string) {
  const invite = inviteReturnPath(redirect);
  return invite ? { redirect: invite } : {};
}

/** The challenge for this page, or null after sending the user back to /login. */
function usePendingChallenge(purpose: SigninChallenge['purpose'], redirect?: string): SigninChallenge | null {
  const navigate = useNavigate();
  const [challenge] = useState(() => loadChallenge());
  const usable =
    challenge && challenge.purpose === purpose && !challengeExpired(challenge) ? challenge : null;
  useEffect(() => {
    if (usable) return;
    if (challenge) setSigninNotice(NOTICES.expired);
    clearChallenge();
    void navigate({ to: '/login', search: signinSearch(redirect), replace: true });
  }, [usable, challenge, navigate, redirect]);
  return usable;
}

function restart(navigate: ReturnType<typeof useNavigate>, notice: string, redirect?: string) {
  clearChallenge();
  setSigninNotice(notice);
  void navigate({ to: '/login', search: signinSearch(redirect), replace: true });
}

export function VerifyPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { redirect?: string };
  const toast = useToast();
  const challenge = usePendingChallenge('verify', search.redirect);
  // An empty list means the engine did not say; assume the usual app code + recovery code.
  const offers = (method: string) =>
    !challenge || challenge.methods.length === 0 || challenge.methods.includes(method);
  const canUseApp = offers('totp');
  const [mode, setMode] = useState<'code' | 'recovery'>(() => (canUseApp ? 'code' : 'recovery'));
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [webauthn] = useState(() => browserSupportsWebAuthn());

  if (!challenge) return <Loading label="Returning to sign in…" />;
  const canRecover = offers('recovery_code');
  // Only when the engine names it: an empty method list means the usual app code + recovery code.
  const canUsePasskey = webauthn && challenge.methods.includes('webauthn');

  const finish = async (factor: SecondFactor | 'passkey') => {
    setBusy(true);
    setError(null);
    try {
      // A second step begun by Google has no email yet (G37): read it before storing the session.
      const session = openInvitedCompany(
        await withAccountEmail(
          factor === 'passkey'
            ? await completeSigninWithPasskey(challenge)
            : await completeSignin(challenge, factor),
        ),
      );
      clearChallenge();
      setSession(session);
      if (factor !== 'passkey' && 'recoveryCode' in factor) void warnIfFewCodesLeft(toast);
      void navigate({ to: returnPath(search.redirect, session) });
    } catch (e) {
      if (e instanceof ApiError && e.codes.some((c) => RESTART_CODES.includes(c))) {
        restart(navigate, NOTICES.expired, search.redirect);
        return;
      }
      if (factor === 'passkey') {
        // Closing the browser prompt is not an error: the button is simply ready again.
        if (!passkeyCancelled(e)) {
          setError(e instanceof DOMException ? PASSKEY_TEXT.browserFailed : errorMessage(e));
        }
        return;
      }
      setError(errorMessage(e));
      if (mode === 'code') setCode('');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'code') {
      if (!isCompleteCode(code)) return setError('Enter the 6 digits your app shows.');
      void finish({ code });
    } else {
      if (!normalizeRecoveryCode(recovery)) return setError('Enter one of your recovery codes.');
      void finish({ recoveryCode: recovery });
    }
  };

  return (
    <AuthCard
      title="Two-step verification"
      intro={
        canUsePasskey ? (
          canUseApp ? (
            <>Use your passkey to finish signing in. No passkey on this device? Use a code instead.</>
          ) : (
            <>
              Use your passkey to finish signing in. No passkey on this device? Enter one of your recovery
              codes.
            </>
          )
        ) : mode === 'code' ? (
          <>
            Open your authenticator app and enter the 6-digit code it shows for <AppName />.
          </>
        ) : (
          <>
            Enter one of the recovery codes you saved when you set up two-step verification. Each code works
            once.
          </>
        )
      }
    >
      {canUsePasskey ? (
        <>
          <Button
            variant="primary"
            size="lg"
            className="w-full"
            disabled={busy}
            onClick={() => void finish('passkey')}
          >
            <KeyRound aria-hidden />
            {busy ? 'Waiting for your passkey…' : 'Use a passkey'}
          </Button>
          <div className="my-5 flex items-center gap-3 text-xs text-subtle">
            <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
          </div>
        </>
      ) : null}
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        {mode === 'code' ? (
          <CodeField
            id="signin-code"
            value={code}
            onChange={setCode}
            onComplete={(c) => void finish({ code: c })}
            busy={busy}
            autoFocus={!canUsePasskey}
          />
        ) : (
          <div>
            <Label htmlFor="signin-recovery">Recovery code</Label>
            <Input
              id="signin-recovery"
              autoComplete="off"
              spellCheck={false}
              autoFocus={!canUsePasskey}
              className="font-mono"
              placeholder="xxxx-xxxx-xxxx-xxxx"
              value={recovery}
              onChange={(e) => setRecovery(e.target.value)}
            />
          </div>
        )}
        {error ? (
          <p role="alert" className="rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        <Button
          type="submit"
          variant={canUsePasskey ? 'secondary' : 'primary'}
          size="lg"
          className="w-full"
          disabled={busy}
        >
          {busy ? 'Checking…' : 'Continue'}
        </Button>
      </form>
      <div className="mt-4 flex flex-col items-start gap-2 text-sm">
        {canRecover && canUseApp ? (
          <Button
            variant="link"
            onClick={() => {
              setError(null);
              setMode(mode === 'code' ? 'recovery' : 'code');
            }}
          >
            {mode === 'code' ? 'Use a recovery code instead' : 'Use a code from my app instead'}
          </Button>
        ) : null}
        <Link
          to="/login"
          className="text-primary hover:underline"
          onClick={() => clearChallenge()}
          search={search.redirect ? { redirect: search.redirect } : {}}
        >
          Back to sign in
        </Link>
      </div>
    </AuthCard>
  );
}

async function warnIfFewCodesLeft(toast: ReturnType<typeof useToast>) {
  try {
    const status = await getTwoStepStatus();
    if (status.recoveryCodesRemaining < 3) {
      toast(
        status.recoveryCodesRemaining === 0
          ? 'You have no recovery codes left. Make new ones in Sign-in & security.'
          : `Only ${status.recoveryCodesRemaining} recovery code${status.recoveryCodesRemaining === 1 ? '' : 's'} left. Make new ones in Sign-in & security.`,
        'info',
      );
    }
  } catch {
    /* the warning is a nicety; never block sign-in on it */
  }
}

export function SetupPage() {
  const appName = useAppName();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { redirect?: string };
  const challenge = usePendingChallenge('setup', search.redirect);
  const [state, dispatch] = useReducer(setupReducer, { step: 'starting' });
  const [session, setPendingSession] = useState<Session | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!challenge || started.current) return;
    started.current = true;
    startSigninSetup(challenge)
      .then((s) => dispatch({ type: 'started', secret: s.secret, otpauthUrl: s.otpauthUrl }))
      .catch((e) => {
        if (e instanceof ApiError && e.codes.some((c) => RESTART_CODES.includes(c))) {
          restart(navigate, NOTICES.expired, search.redirect);
          return;
        }
        dispatch({ type: 'startFailed', error: errorMessage(e) });
      });
  }, [challenge, navigate, search.redirect]);

  useEffect(() => {
    if (state.step !== 'done' || !session) return;
    // Signed in only now, after the codes were saved: the session was held back until then.
    clearChallenge();
    void withAccountEmail(session).then((signedIn) => {
      const full = openInvitedCompany(signedIn);
      setSession(full);
      void navigate({ to: returnPath(search.redirect, full) });
    });
  }, [state.step, session, navigate, search.redirect]);

  useEffect(() => {
    if (state.step !== 'codes') return;
    // Leaving now would lose the codes (they are shown once) and the held-back session.
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [state.step]);

  if (!challenge) return <Loading label="Returning to sign in…" />;

  const confirm = async (code: string) => {
    try {
      const result = await confirmSigninSetup(challenge, code);
      // The challenge is spent once setup is confirmed; don't leave it in sessionStorage while codes are shown.
      clearChallenge();
      setPendingSession(result.session);
      dispatch({ type: 'confirmed', codes: result.recoveryCodes });
    } catch (e) {
      if (e instanceof ApiError && e.codes.some((c) => RESTART_CODES.includes(c))) {
        restart(navigate, NOTICES.expired, search.redirect);
        return;
      }
      dispatch({ type: 'confirmFailed', error: errorMessage(e) });
    }
  };

  return (
    <AuthCard
      title={state.step === 'codes' ? 'Save your recovery codes' : 'Set up two-step verification'}
      intro={
        state.step === 'codes'
          ? null
          : 'Your company asks everyone to confirm sign-ins with a code from their phone. Set it up once to continue.'
      }
    >
      {state.step === 'starting' ? <Loading label="Preparing your setup…" /> : null}
      {state.step === 'failed' ? (
        <div className="space-y-3">
          <p role="alert" className="rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
            {state.error}
          </p>
          <Link
            to="/login"
            search={signinSearch(search.redirect)}
            className="text-sm text-primary hover:underline"
            onClick={() => clearChallenge()}
          >
            Back to sign in
          </Link>
        </div>
      ) : null}
      {state.step === 'scan' ? (
        <AuthenticatorSetup
          secret={state.secret}
          otpauthUrl={state.otpauthUrl}
          error={state.error}
          onConfirm={confirm}
          onCancel={() => {
            clearChallenge();
            void navigate({ to: '/login', search: signinSearch(search.redirect) });
          }}
        />
      ) : null}
      {state.step === 'codes' ? (
        <RecoveryCodesPanel
          codes={state.codes}
          email={challenge.email}
          saved={state.saved}
          onSavedChange={(saved) => dispatch({ type: 'toggleSaved', saved })}
          onDone={() => dispatch({ type: 'finish' })}
          doneLabel={`Continue to ${appName}`}
        />
      ) : null}
      {state.step === 'done' ? <Loading label="Signing you in…" /> : null}
    </AuthCard>
  );
}
