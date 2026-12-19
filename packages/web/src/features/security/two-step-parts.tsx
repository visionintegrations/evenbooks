/**
 * Building blocks of the two-step screens (M8b): the code field, the authenticator setup step (QR + manual key +
 * confirm) and the one-time recovery-code list. Used by the sign-in pages and by Sign-in & security.
 * All wording is our own (rule 4).
 */
import { useId, useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Copy, Download, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import {
  formatSecret,
  isCompleteCode,
  normalizeCode,
  recoveryCodesText,
  recoveryCodesFileName,
} from '@/lib/auth/two-step';
import { useAppName } from '@/lib/app-name';

/**
 * Six-digit code input: numeric keypad on phones, one-time-code autofill, digits only. Calls `onComplete` once
 * the sixth digit is typed or pasted (auto-submit), unless `busy`.
 */
export function CodeField({
  id,
  label = '6-digit code',
  value,
  onChange,
  onComplete,
  busy,
  error,
  autoFocus,
}: {
  id: string;
  label?: string;
  value: string;
  onChange: (value: string) => void;
  onComplete?: (code: string) => void;
  busy?: boolean;
  error?: string | null;
  autoFocus?: boolean;
}) {
  const errorId = `${id}-error`;
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name="one-time-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={7}
        autoFocus={autoFocus}
        className="font-mono text-lg tracking-[0.4em]"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        value={value}
        onChange={(e) => {
          const next = normalizeCode(e.target.value);
          onChange(next);
          if (!busy && onComplete && isCompleteCode(next) && next !== value) onComplete(next);
        }}
      />
      {error ? (
        <p id={errorId} className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Step 1 of setup: scan the QR code (or type the key), then confirm with a code from the app. */
export function AuthenticatorSetup({
  secret,
  otpauthUrl,
  error,
  onConfirm,
  onCancel,
}: {
  secret: string;
  otpauthUrl: string;
  error?: string | null;
  onConfirm: (code: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  const id = useId();

  const submit = async (value: string) => {
    if (!isCompleteCode(value)) {
      setLocal('Enter the 6 digits your app shows.');
      return;
    }
    setLocal(null);
    setBusy(true);
    try {
      await onConfirm(value);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void submit(code);
      }}
    >
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li>Open an authenticator app on your phone (any app that makes 6-digit sign-in codes works).</li>
        <li>Add an account in the app and scan this QR code.</li>
        <li>Type the code the app shows to finish.</li>
      </ol>
      <div className="flex flex-wrap items-start gap-5">
        <div className="rounded-md border border-border bg-white p-3" data-testid="two-step-qr">
          <QRCodeSVG value={otpauthUrl} size={168} title="QR code for your authenticator app" />
        </div>
        <div className="min-w-0 flex-1 text-sm">
          <p className="text-muted">Can’t scan it? Type this key into the app instead:</p>
          <p
            className="mt-1 select-all break-all rounded-sm bg-surface-2 px-2 py-1.5 font-mono text-sm"
            data-testid="two-step-secret"
          >
            {formatSecret(secret)}
          </p>
          <p className="mt-1 text-xs text-subtle">Choose “time-based” if the app asks.</p>
        </div>
      </div>
      <CodeField
        id={`${id}-code`}
        label="Code from your app"
        value={code}
        onChange={setCode}
        onComplete={(c) => void submit(c)}
        busy={busy}
        error={local}
      />
      <FormAlert>{error}</FormAlert>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Checking…' : 'Turn on'}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** The recovery codes, shown once: copy, download, print, and a "saved them" check before Done. */
export function RecoveryCodesPanel({
  codes,
  email,
  saved,
  onSavedChange,
  onDone,
  doneLabel = 'Done',
}: {
  codes: string[];
  email?: string;
  saved: boolean;
  onSavedChange: (saved: boolean) => void;
  onDone: () => void;
  doneLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  const appName = useAppName();
  const text = recoveryCodesText(codes, email, new Date(), appName);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = recoveryCodesFileName(appName);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const print = () => {
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w) return;
    const pre = w.document.createElement('pre');
    pre.textContent = text;
    w.document.body.appendChild(pre);
    w.print();
  };

  return (
    <div className="space-y-4">
      <div className="rounded-md border border-warning/50 bg-warning-soft px-3 py-2 text-sm">
        Save these recovery codes now. Each one signs you in once if you lose your phone. You won’t see them
        again.
      </div>
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md border border-border bg-surface-2 px-4 py-3 font-mono text-sm"
      >
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={() => void copy()}>
          <Copy /> {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button type="button" size="sm" onClick={download}>
          <Download /> Download
        </Button>
        <Button type="button" size="sm" onClick={print}>
          <Printer /> Print
        </Button>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox id={`${id}-saved`} checked={saved} onCheckedChange={(v) => onSavedChange(v === true)} />
        <Label htmlFor={`${id}-saved`} className="mb-0">
          I saved my recovery codes somewhere safe
        </Label>
      </div>
      <Button type="button" variant="primary" disabled={!saved} onClick={onDone}>
        {doneLabel}
      </Button>
    </div>
  );
}
