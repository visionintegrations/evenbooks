/**
 * Passkeys on Sign-in & security (G36, design/m8-g36-g37-passkeys-google.md §3.3): list, add on this device,
 * rename and remove. Adding and removing ask for the proof the engine wants (§2): the password when the account
 * has one, plus an existing passkey, an authenticator code or a recovery code once any two-step method exists.
 */
import { useId, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api/errors';
import {
  addPasskey,
  checkPasskeyName,
  defaultPasskeyName,
  factorChoices,
  getPasskeys,
  PASSKEY_NAME_MAX,
  removePasskey,
  renamePasskey,
  type PasskeyCredential,
  type PasskeyFactor,
  type PasskeyOverview,
  type PasskeyProof,
} from '@/lib/auth/passkey-api';
import { useSession } from '@/lib/auth/session';
import { isCompleteCode, normalizeRecoveryCode } from '@/lib/auth/two-step';
import {
  browserSupportsWebAuthn,
  passkeyAlreadyHere,
  passkeyCancelled,
  PASSKEY_TEXT,
} from '@/lib/auth/webauthn';
import { CodeField, RecoveryCodesPanel } from './two-step-parts';

export const passkeysKey = ['security', 'passkeys'] as const;

const formatWhen = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';

/** What a failed add or remove shows; null shows nothing (the person closed the browser prompt). */
export function passkeyActionMessage(e: unknown): string | null {
  if (passkeyCancelled(e)) return null;
  if (passkeyAlreadyHere(e)) return PASSKEY_TEXT.alreadyHere;
  if (e instanceof DOMException) return PASSKEY_TEXT.browserFailed;
  return errorMessage(e);
}

/** The body of the Passkeys card (the page draws the card). */
export function PasskeysSection() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const passkeys = useQuery({ queryKey: passkeysKey, queryFn: getPasskeys });
  const [supported] = useState(() => browserSupportsWebAuthn());
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PasskeyCredential | null>(null);
  // Passkeys and the two-step status move together (the first passkey turns two-step on, the last turns it off).
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['security'] });

  return (
    <>
      <p className="text-sm text-muted">
        Sign in with your fingerprint, face or device PIN instead of typing a password. A passkey also counts
        as your second step, so it works even when your company asks for two-step verification.
      </p>
      {passkeys.isPending ? <Loading /> : null}
      {passkeys.isError ? <LoadError error={passkeys.error} onRetry={() => void passkeys.refetch()} /> : null}
      {passkeys.data ? (
        <>
          {passkeys.data.credentials.length === 0 ? (
            <p className="mt-3 text-sm">No passkeys yet.</p>
          ) : (
            <ul
              aria-label="Your passkeys"
              className="mt-3 divide-y divide-border rounded-md border border-border text-sm"
            >
              {passkeys.data.credentials.map((p) => (
                <PasskeyRow key={p.id} passkey={p} onRemove={() => setRemoving(p)} onRenamed={refresh} />
              ))}
            </ul>
          )}
          {supported ? (
            <Button className="mt-3" onClick={() => setAdding(true)}>
              <KeyRound aria-hidden />
              Add a passkey
            </Button>
          ) : (
            <p className="mt-3 text-sm text-muted">
              This browser can’t make passkeys. Try a current version of Chrome, Edge, Safari or Firefox.
            </p>
          )}
          <ProofDialog
            open={adding}
            onOpenChange={setAdding}
            overview={passkeys.data}
            withName
            title="Add a passkey"
            description="First confirm it’s you. Then your browser or phone asks you to make the passkey."
            confirmLabel="Continue"
            onDone={refresh}
            onSubmit={async (name, proof) => {
              const result = await addPasskey(name, proof);
              if (result.recoveryCodes.length > 0) return { codes: result.recoveryCodes };
              toast('Passkey added.');
              void refresh();
            }}
          />
          <ProofDialog
            open={removing !== null}
            onOpenChange={(open) => (open ? undefined : setRemoving(null))}
            overview={passkeys.data}
            danger
            title={`Remove “${removing?.name || 'Passkey'}”?`}
            description="You won’t be able to sign in with it any more. Confirm it’s you to remove it."
            confirmLabel="Remove"
            onSubmit={async (_name, proof) => {
              if (!removing) return;
              const last = await removePasskey(removing.id, proof);
              toast(
                last
                  ? 'Passkey removed. Two-step verification is off, and your other devices were signed out.'
                  : 'Passkey removed.',
              );
              void refresh();
            }}
          />
        </>
      ) : null}
    </>
  );
}

function PasskeyRow({
  passkey: p,
  onRemove,
  onRenamed,
}: {
  passkey: PasskeyCredential;
  onRemove: () => void;
  onRenamed: () => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = p.name || 'Passkey';

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const checked = checkPasskeyName(name);
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    setError(null);
    try {
      await renamePasskey(p.id, checked.name);
      setEditing(false);
      onRenamed();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <li className="px-3 py-2">
        <form className="flex flex-wrap items-end gap-2" onSubmit={save} noValidate>
          <div className="min-w-[200px] flex-1">
            <Label htmlFor={`${id}-name`}>Passkey name</Label>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={PASSKEY_NAME_MAX + 20}
              autoFocus
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setEditing(false);
              setName(p.name);
              setError(null);
            }}
          >
            Cancel
          </Button>
        </form>
        {error ? (
          <p id={`${id}-error`} className="mt-1 text-xs text-danger">
            {error}
          </p>
        ) : null}
      </li>
    );
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2" data-testid="passkey-row">
      <div>
        <div className="flex items-center gap-2">
          <span className="font-medium">{label}</span>
          {p.backedUp ? <Badge>Synced</Badge> : null}
        </div>
        <div className="text-xs text-muted">
          {p.createdAt ? `Added ${formatWhen(p.createdAt)} · ` : ''}
          {p.lastUsedAt ? `Last used ${formatWhen(p.lastUsedAt)}` : 'Never used'}
        </div>
      </div>
      <div className="flex gap-1">
        <Button
          variant="ghost"
          aria-label={`Rename ${label}`}
          onClick={() => {
            setName(p.name);
            setEditing(true);
          }}
        >
          Rename
        </Button>
        <Button variant="ghost" aria-label={`Remove ${label}`} onClick={onRemove}>
          Remove
        </Button>
      </div>
    </li>
  );
}

const FACTOR_LABELS: Record<PasskeyFactor['kind'], string> = {
  passkey: 'A passkey you already have',
  code: 'Code from your authenticator app',
  recovery: 'A recovery code',
  none: '',
};

/**
 * Asks for the proof (and, when adding, a name). `onSubmit` may return recovery codes to show before closing (the
 * first two-step method makes them).
 */
function ProofDialog({
  open,
  onOpenChange,
  overview,
  withName,
  title,
  description,
  confirmLabel,
  danger,
  onSubmit,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  overview: PasskeyOverview;
  withName?: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onSubmit: (name: string, proof: PasskeyProof) => Promise<{ codes: string[] } | void>;
  onDone?: () => void;
}) {
  const id = useId();
  const session = useSession();
  const choices = factorChoices(overview);
  const [name, setName] = useState(() => defaultPasskeyName());
  const [password, setPassword] = useState('');
  const [kind, setKind] = useState<PasskeyFactor['kind']>(choices[0] ?? 'none');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const activeKind = choices.includes(kind) ? kind : (choices[0] ?? 'none');

  const reset = () => {
    setName(defaultPasskeyName());
    setPassword('');
    setKind(choices[0] ?? 'none');
    setCode('');
    setRecovery('');
    setError(null);
    setCodes(null);
    setSaved(false);
  };
  const close = () => {
    reset();
    onOpenChange(false);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let finalName = '';
    if (withName) {
      const checked = checkPasskeyName(name);
      if (!checked.ok) return setError(checked.error);
      finalName = checked.name;
    }
    if (overview.hasPassword && !password) return setError('Enter your password.');
    let factor: PasskeyFactor = { kind: 'none' };
    if (activeKind === 'passkey') factor = { kind: 'passkey' };
    if (activeKind === 'code') {
      if (!isCompleteCode(code)) return setError('Enter the 6-digit code from your authenticator app.');
      factor = { kind: 'code', code };
    }
    if (activeKind === 'recovery') {
      if (!normalizeRecoveryCode(recovery)) return setError('Enter one of your recovery codes.');
      factor = { kind: 'recovery', recoveryCode: recovery };
    }
    setBusy(true);
    setError(null);
    try {
      const shown = await onSubmit(finalName, {
        ...(overview.hasPassword ? { password } : {}),
        factor,
      });
      if (shown && shown.codes.length > 0) {
        setCodes(shown.codes);
        setSaved(false);
      } else close();
    } catch (err) {
      setError(passkeyActionMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (codes) {
    // The first two-step method makes recovery codes; they are shown once and must stay until saved.
    return (
      <Dialog open onOpenChange={(next) => (next || !saved ? undefined : (close(), onDone?.()))}>
        <DialogContent title="Passkey added. Save your recovery codes." className="w-[min(520px,92vw)]">
          <p className="mb-3 text-sm text-muted">
            Two-step verification is now on. If you lose this device, a recovery code gets you in.
          </p>
          <RecoveryCodesPanel
            codes={codes}
            email={session?.email}
            saved={saved}
            onSavedChange={setSaved}
            onDone={() => {
              close();
              onDone?.();
            }}
          />
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent title={title} description={description} className="w-[min(520px,92vw)]">
        <form className="space-y-4" onSubmit={submit} noValidate>
          {withName ? (
            <div>
              <Label htmlFor={`${id}-name`}>Name for this passkey</Label>
              <Input
                id={`${id}-name`}
                value={name}
                maxLength={PASSKEY_NAME_MAX + 20}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          ) : null}
          {overview.hasPassword ? (
            <div>
              <Label htmlFor={`${id}-password`}>Your password</Label>
              <Input
                id={`${id}-password`}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus={!withName}
              />
            </div>
          ) : null}
          {choices.length > 0 ? (
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">Also confirm with</legend>
              {choices.map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={`${id}-factor`}
                    value={c}
                    checked={activeKind === c}
                    onChange={() => setKind(c)}
                  />
                  {FACTOR_LABELS[c]}
                </label>
              ))}
            </fieldset>
          ) : null}
          {activeKind === 'passkey' ? (
            <p className="text-sm text-muted">Your browser will ask for one of your passkeys.</p>
          ) : null}
          {activeKind === 'code' ? (
            <CodeField
              id={`${id}-code`}
              label="Code from your authenticator app"
              value={code}
              onChange={setCode}
            />
          ) : null}
          {activeKind === 'recovery' ? (
            <div>
              <Label htmlFor={`${id}-recovery`}>Recovery code</Label>
              <Input
                id={`${id}-recovery`}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                value={recovery}
                onChange={(e) => setRecovery(e.target.value)}
              />
            </div>
          ) : null}
          <FormAlert>{error}</FormAlert>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={busy}>
              {busy ? 'Working…' : confirmLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
