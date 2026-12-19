import type { FormEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { FormAlert } from '@/components/ui/query-state';

/** The one confirmation dialog of the system page: a form with an error line and Cancel / confirm buttons. */
export function ActionDialog({
  title,
  description,
  children,
  error,
  confirmLabel,
  danger,
  pending,
  canSubmit,
  onSubmit,
  onClose,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  error: string | null;
  confirmLabel: string;
  danger?: boolean;
  pending: boolean;
  canSubmit: boolean;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit && !pending) onSubmit();
  };
  return (
    <Dialog open onOpenChange={(open) => (!open && !pending ? onClose() : undefined)}>
      <DialogContent title={title} description={description} closeDisabled={pending}>
        <form onSubmit={submit} className="space-y-3">
          {children}
          <div aria-live="polite">{error ? <FormAlert>{error}</FormAlert> : null}</div>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button type="button" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={!canSubmit || pending}>
              {pending ? 'Working…' : confirmLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
