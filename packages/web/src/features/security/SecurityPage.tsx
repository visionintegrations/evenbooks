/**
 * Sign-in & security (M8b, design/m8-security-mfa.md §2.4 and §2.8), from the account menu: two-step verification
 * on/off, new recovery codes, passkeys (read-only until passkey management comes to this app) and sign out
 * everywhere. Each section is the signed-in person's own; nothing here is per company.
 */
import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api/errors';
import { signOut, useSession } from '@/lib/auth/session';
import { NOTICES, setSigninNotice, setupReducer } from '@/lib/auth/two-step';
import {
  confirmTwoStepSetup,
  disableTwoStep,
  getTwoStepStatus,
  listPasskeys,
  regenerateRecoveryCodes,
  signOutEverywhere,
  startTwoStepSetup,
  type SecondFactor,
} from '@/lib/auth/two-step-api';
import { ReauthDialog } from './ReauthDialog';
import { AuthenticatorSetup, RecoveryCodesPanel } from './two-step-parts';

export const securityKeys = {
  status: ['security', 'two-step-status'] as const,
  passkeys: ['security', 'passkeys'] as const,
};

const formatWhen = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';

function Section({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-lg border border-border bg-surface p-5">
      <h2 className="mb-3 flex items-center gap-2 text-base font-semibold [&_svg]:size-4 [&_svg]:text-muted">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

export function SecurityPage() {
  const session = useSession();
  return (
    <div className="mx-auto max-w-3xl space-y-5 px-6 py-6">
      <div>
        <h1 className="text-2xl font-semibold">Sign-in &amp; security</h1>
        <p className="mt-1 text-sm text-muted">
          How you sign in to Evenbooks. These settings follow you to every company you belong to.
        </p>
      </div>
      {session?.mode !== 'api' ? (
        <p className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
          You are exploring sample data. Sign in with an account to manage two-step verification.
        </p>
      ) : (
        <>
          <TwoStepSection />
          <PasskeysSection />
          <SignOutEverywhereSection />
        </>
      )}
    </div>
  );
}

function TwoStepSection() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const status = useQuery({ queryKey: securityKeys.status, queryFn: getTwoStepStatus });
  const [setupOpen, setSetupOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [codesOpen, setCodesOpen] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['security'] });

  return (
    <Section title="Two-step verification" icon={<ShieldCheck />}>
      <p className="text-sm text-muted">
        After your password, Evenbooks asks for a 6-digit code from an authenticator app on your phone.
        Someone who learns your password still can’t get in.
      </p>
      {status.isPending ? <Loading /> : null}
      {status.isError ? <LoadError error={status.error} onRetry={() => void status.refetch()} /> : null}
      {status.data ? (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="two-step-status">
            {status.data.enabled ? (
              <>
                <Badge tone="positive">On</Badge>
                {status.data.enabledAt ? <span>since {formatWhen(status.data.enabledAt)}</span> : null}
                <span className="text-muted">
                  · {status.data.recoveryCodesRemaining} recovery code
                  {status.data.recoveryCodesRemaining === 1 ? '' : 's'} left
                </span>
              </>
            ) : (
              <Badge>Off</Badge>
            )}
          </div>
          {status.data.enabled && status.data.recoveryCodesRemaining < 3 ? (
            <p className="rounded-md border border-warning/50 bg-warning-soft px-3 py-2 text-sm">
              You are running low on recovery codes. Make a new set so you can still get in without your
              phone.
            </p>
          ) : null}
          {status.data.enabled ? (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setCodesOpen(true)}>Make new recovery codes</Button>
              <Button variant="ghost" onClick={() => setDisableOpen(true)}>
                Turn off
              </Button>
            </div>
          ) : setupOpen ? null : (
            <Button variant="primary" onClick={() => setSetupOpen(true)}>
              Set up two-step verification
            </Button>
          )}
          {setupOpen && !status.data.enabled ? (
            <EnrolFlow
              onClose={() => {
                setSetupOpen(false);
                void refresh();
              }}
            />
          ) : null}
        </div>
      ) : null}

      <ReauthDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        title="Turn off two-step verification?"
        description="Signing in will need only your password. Your other signed-in devices will be signed out."
        confirmLabel="Turn off"
        danger
        needsFactor
        onSubmit={async (password, factor) => {
          await disableTwoStep(password, requireFactor(factor));
          toast('Two-step verification is off.');
          void refresh();
        }}
      />
      <NewCodesDialog open={codesOpen} onOpenChange={setCodesOpen} onDone={() => void refresh()} />
    </Section>
  );
}

/** Self-service enrolment: start → scan + confirm → save the recovery codes. */
function EnrolFlow({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [state, dispatch] = useReducer(setupReducer, { step: 'starting' });
  const started = useRef(false);

  useEffect(() => {
    // Once per open: starting again would replace the secret the person may already have scanned.
    if (started.current) return;
    started.current = true;
    startTwoStepSetup()
      .then((s) => dispatch({ type: 'started', secret: s.secret, otpauthUrl: s.otpauthUrl }))
      .catch((e) => dispatch({ type: 'startFailed', error: errorMessage(e) }));
  }, []);

  return (
    <div className="rounded-md border border-border p-4">
      {state.step === 'starting' ? <Loading label="Preparing your setup…" /> : null}
      {state.step === 'failed' ? (
        <div className="space-y-3">
          <FormAlert>{state.error}</FormAlert>
          <Button onClick={onClose}>Close</Button>
        </div>
      ) : null}
      {state.step === 'scan' ? (
        <AuthenticatorSetup
          secret={state.secret}
          otpauthUrl={state.otpauthUrl}
          error={state.error}
          onCancel={onClose}
          onConfirm={async (code) => {
            try {
              const codes = await confirmTwoStepSetup(code);
              dispatch({ type: 'confirmed', codes });
            } catch (e) {
              dispatch({ type: 'confirmFailed', error: errorMessage(e) });
            }
          }}
        />
      ) : null}
      {state.step === 'codes' ? (
        <>
          <h3 className="mb-3 font-semibold">Two-step verification is on. Save your recovery codes.</h3>
          <RecoveryCodesPanel
            codes={state.codes}
            email={session?.email}
            saved={state.saved}
            onSavedChange={(saved) => dispatch({ type: 'toggleSaved', saved })}
            onDone={() => {
              dispatch({ type: 'finish' });
              onClose();
            }}
          />
        </>
      ) : null}
    </div>
  );
}

/** The dialogs above always ask for a second factor (`needsFactor`), so one is always passed. */
function requireFactor(factor: SecondFactor | null): SecondFactor {
  if (!factor) throw new Error('Enter a code from your authenticator app or a recovery code.');
  return factor;
}

function NewCodesDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const session = useSession();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const close = () => {
    setCodes(null);
    setSaved(false);
    onOpenChange(false);
    onDone();
  };
  if (codes) {
    // Open for as long as there are codes to show: the re-auth dialog closes itself (and `open` with it) as soon
    // as the codes arrive, and the codes must stay on screen until the person says they saved them.
    return (
      <Dialog open onOpenChange={(next) => (next || !saved ? undefined : close())}>
        <DialogContent title="Your new recovery codes" className="w-[min(520px,92vw)]">
          <p className="mb-3 text-sm text-muted">Your old recovery codes no longer work.</p>
          <RecoveryCodesPanel
            codes={codes}
            email={session?.email}
            saved={saved}
            onSavedChange={setSaved}
            onDone={close}
          />
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <ReauthDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Make new recovery codes?"
      description="You get 10 new codes and every old code stops working."
      confirmLabel="Make new codes"
      needsFactor
      onSubmit={async (password, factor) => {
        setSaved(false);
        setCodes(await regenerateRecoveryCodes(password, requireFactor(factor)));
      }}
    />
  );
}

function PasskeysSection() {
  const passkeys = useQuery({ queryKey: securityKeys.passkeys, queryFn: listPasskeys });
  return (
    <Section title="Passkeys and security keys" icon={<KeyRound />}>
      <p className="text-sm text-muted">
        Passkeys added in the classic app are listed here. Adding and removing them comes to this app later;
        until then, use the classic app.
      </p>
      {passkeys.isPending ? <Loading /> : null}
      {passkeys.isError ? <LoadError error={passkeys.error} onRetry={() => void passkeys.refetch()} /> : null}
      {passkeys.data ? (
        passkeys.data.length === 0 ? (
          <p className="mt-3 text-sm">No passkeys yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border rounded-md border border-border text-sm">
            {passkeys.data.map((p) => (
              <li key={p.id} className="flex items-center justify-between px-3 py-2">
                <span className="font-medium">{p.name || 'Passkey'}</span>
                <span className="text-muted">
                  {p.lastUsedAt ? `Last used ${formatWhen(p.lastUsedAt)}` : 'Not used yet'}
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </Section>
  );
}

function SignOutEverywhereSection() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOutEverywhere();
      setSigninNotice(NOTICES.signedOutEverywhere);
      signOut();
      void navigate({ to: '/login' });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Section title="Sign out everywhere" icon={<LogOut />}>
      <p className="text-sm text-muted">
        Lost a device, or signed in on a shared computer? End every Evenbooks session on every device at once,
        including this one.
      </p>
      <Button className="mt-3" onClick={() => setOpen(true)}>
        Sign out everywhere
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Sign out everywhere?"
          description="You’ll need to sign in again on every device."
        >
          <FormAlert>{error}</FormAlert>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void confirm()} disabled={busy}>
              {busy ? 'Signing out…' : 'Sign out everywhere'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Section>
  );
}
