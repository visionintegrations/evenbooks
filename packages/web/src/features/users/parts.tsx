/** Small shared pieces of the Manage users screens. */
import type { ReactNode } from 'react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { FormAlert } from '@/components/ui/query-state';

/**
 * A button that may be disabled for a reason. Disabled buttons take no pointer events, so the reason (tooltip) sits
 * on a wrapper.
 */
export function GuardedButton({ reason, disabled, children, ...props }: ButtonProps & { reason?: string }) {
  return (
    <span title={disabled ? reason : undefined} className="inline-flex">
      <Button disabled={disabled} {...props}>
        {children}
      </Button>
    </span>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirm,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirm: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent title={title} className="w-[min(460px,92vw)]">
        <div className="space-y-3 text-sm">
          <p>{body}</p>
          {error ? <FormAlert>{error}</FormAlert> : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Keep
            </Button>
            <Button variant="danger" disabled={busy} onClick={onConfirm}>
              {confirm}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function FieldError({ id, children }: { id: string; children?: string }) {
  if (!children) return null;
  return (
    <p id={id} className="mt-1 text-xs text-danger">
      {children}
    </p>
  );
}
