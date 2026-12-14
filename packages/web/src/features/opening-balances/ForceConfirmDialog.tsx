import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { formatDate } from '@/lib/dates';
import type { OpeningConflicts } from './types';

/**
 * "Post anyway" confirmation: earlier-dated transactions or an A/R / A/P difference. The button stays disabled
 * until the box is ticked; only then does the wizard send `force: true`.
 */
export function ForceConfirmDialog({
  open,
  onOpenChange,
  conversionDate,
  conflicts,
  arAp,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversionDate: string;
  conflicts: OpeningConflicts | null;
  arAp: boolean;
  busy: boolean;
  onConfirm: () => void;
}) {
  const [ticked, setTicked] = useState(false);
  // The parent also closes the dialog itself (after a post attempt), so start unticked on every open.
  useEffect(() => {
    if (open) setTicked(false);
  }, [open]);
  const change = (o: boolean) => {
    if (!o) setTicked(false);
    onOpenChange(o);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent title="Post opening balances anyway?">
        <div className="space-y-3 text-sm">
          {conflicts && conflicts.count > 0 ? (
            <p>
              Your books already have {conflicts.count} transaction{conflicts.count === 1 ? '' : 's'} dated on
              or before {formatDate(conversionDate)}. Those amounts are probably part of the balances you
              entered too, so posting now may count them twice. Choosing a conversion date before them, or
              removing them first, avoids that.
            </p>
          ) : null}
          {arAp ? (
            <p>
              An A/R or A/P balance you entered doesn’t match the open invoices or bills you imported. Opening
              balances never post to A/R or A/P, so the difference stays until you fix the open items.
            </p>
          ) : null}
          <label className="flex items-center gap-2 font-medium">
            <Checkbox checked={ticked} onCheckedChange={(v) => setTicked(v === true)} />I understand, post
            anyway
          </label>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => change(false)}>Cancel</Button>
          <Button variant="cta" disabled={!ticked || busy} onClick={onConfirm}>
            {busy ? 'Posting…' : 'Post anyway'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
