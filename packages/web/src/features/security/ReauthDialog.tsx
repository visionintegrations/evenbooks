import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { errorMessage } from '@/lib/api/errors';
import { isCompleteCode, normalizeRecoveryCode } from '@/lib/auth/two-step';
import type { SecondFactor } from '@/lib/auth/two-step-api';
import { CodeField } from './two-step-parts';

/**
 * Asks for the password again plus a second factor before a sensitive two-step change (turn off, new recovery
 * codes, an admin reset). `needsFactor: false` asks for the password only (an admin without two-step).
 * `onSubmit` may return content to show in place of the form (e.g. the new recovery codes).
 */
export function ReauthDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  danger,
  needsFactor = true,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  needsFactor?: boolean;
  onSubmit: (password: string, factor: SecondFactor | null) => Promise<ReactNode | void>;
}) {
  const id = useId();
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'code' | 'recovery'>('code');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReactNode | null>(null);

  const reset = () => {
    setPassword('');
    setCode('');
    setRecovery('');
    setMode('code');
    setError(null);
    setResult(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return setError('Enter your password.');
    let factor: SecondFactor | null = null;
    if (needsFactor) {
      if (mode === 'code') {
        if (!isCompleteCode(code)) return setError('Enter the 6-digit code from your authenticator app.');
        factor = { code };
      } else {
        if (!normalizeRecoveryCode(recovery)) return setError('Enter one of your recovery codes.');
        factor = { recoveryCode: recovery };
      }
    }
    setBusy(true);
    setError(null);
    try {
      const shown = await onSubmit(password, factor);
      if (shown) setResult(shown);
      else {
        reset();
        onOpenChange(false);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent
        title={title}
        description={result ? undefined : description}
        className="w-[min(520px,92vw)]"
      >
        {result ? (
          result
        ) : (
          <form className="space-y-4" onSubmit={submit} noValidate>
            <div>
              <Label htmlFor={`${id}-password`}>Your password</Label>
              <Input
                id={`${id}-password`}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
              />
            </div>
            {needsFactor ? (
              mode === 'code' ? (
                <CodeField
                  id={`${id}-code`}
                  label="Code from your authenticator app"
                  value={code}
                  onChange={setCode}
                />
              ) : (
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
              )
            ) : null}
            {needsFactor ? (
              <Button
                type="button"
                variant="link"
                onClick={() => setMode(mode === 'code' ? 'recovery' : 'code')}
              >
                {mode === 'code' ? 'Use a recovery code instead' : 'Use a code from my app instead'}
              </Button>
            ) : null}
            <FormAlert>{error}</FormAlert>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  reset();
                  onOpenChange(false);
                }}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={busy}>
                {busy ? 'Working…' : confirmLabel}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
