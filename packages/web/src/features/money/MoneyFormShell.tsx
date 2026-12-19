/**
 * Shared frame of the M8 P2 money movement forms: full-screen header, scrolling body, the dark footer bar, and the
 * read-only view footer with Void (confirm first). P2 has no edit: a saved document opens read-only.
 */
import { useState, type ReactNode } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/misc';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { MONEY_KEYS } from '@/data/money/queries';
import { ConfirmDialog } from '@/features/banking/rules/ConfirmDialog';
import { errorMessage } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';

export function MoneyFormShell({
  title,
  icon,
  sample,
  voided,
  onClose,
  onSubmit,
  footer,
  children,
}: {
  title: string;
  icon: ReactNode;
  sample: boolean;
  voided?: boolean;
  onClose: () => void;
  /** New documents submit (Save and close); view pages leave it out. */
  onSubmit?: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label={title}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.();
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        {icon}
        <h1 className="text-lg font-semibold">{title}</h1>
        {voided ? <Badge tone="danger">Voided</Badge> : null}
        {sample ? <Badge tone="warning">Sample data</Badge> : null}
        <button
          type="button"
          className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
          aria-label="Close"
          onClick={onClose}
        >
          <X className="size-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1100px] px-6 py-5">{children}</div>
      </div>
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        {footer}
      </div>
    </form>
  );
}

/** Close goes back when there is history, otherwise to `fallback`. */
export function useClose(fallback: string) {
  const navigate = useNavigate();
  const router = useRouter();
  return () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: fallback });
  };
}

/** Footer of a new document: Cancel, Clear, Save and new, Save and close. */
export function NewFooter({
  onCancel,
  onClear,
  onSaveNew,
  saving,
}: {
  onCancel: () => void;
  onClear: () => void;
  onSaveNew: () => void;
  saving: boolean;
}) {
  return (
    <>
      <Button variant="footer" onClick={onCancel}>
        Cancel
      </Button>
      <Button variant="footer" onClick={onClear}>
        Clear
      </Button>
      <div className="ml-auto flex gap-2">
        <Button variant="footer" onClick={onSaveNew} disabled={saving}>
          Save and new
        </Button>
        <Button variant="footer-primary" type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save and close'}
        </Button>
      </div>
    </>
  );
}

/**
 * Footer of a saved document: Close, and Void while it is posted and the role may void (Cashflow / Delete, the
 * permission the engine checks). Void asks first, then refreshes balances and lists.
 */
export function ViewFooter({
  what,
  voided,
  ability = ['Cashflow', 'Delete'],
  onClose,
  onVoid,
}: {
  /** "deposit", "transfer", … for the dialog and toast. */
  what: string;
  voided: boolean;
  /** Subject and action the engine checks for the void (M8 P8 inventory adjustments pass their own). */
  ability?: [string, string];
  onClose: () => void;
  onVoid: () => Promise<unknown>;
}) {
  const can = useCan();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onVoid();
      await Promise.all(MONEY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      setOpen(false);
      toast(`The ${what} is voided.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="footer" onClick={onClose}>
        Close
      </Button>
      {error ? (
        <span role="alert" className="text-sm font-medium text-footer-bar-fg">
          {error}
        </span>
      ) : null}
      <div className="ml-auto flex gap-2">
        {!voided && can(ability[0], ability[1]) ? (
          <Button variant="footer" onClick={() => setOpen(true)}>
            Void
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={open}
        title={`Void this ${what}?`}
        message={`Voiding keeps the ${what} on file but cancels its effect on your accounts. You can’t undo a void; enter the ${what} again if you need it back.`}
        confirmLabel={`Void ${what}`}
        busy={busy}
        onConfirm={() => void confirm()}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}

/** A read-only field on a view page. */
export function ReadField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-[13px] font-medium text-muted">{label}</p>
      <p className="min-h-9 py-2 text-sm text-fg">{children || '—'}</p>
    </div>
  );
}

/** The big amount in the header corner. */
export function BigAmount({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="text-right">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
        {children}
      </p>
    </div>
  );
}

export { FormAlert };
