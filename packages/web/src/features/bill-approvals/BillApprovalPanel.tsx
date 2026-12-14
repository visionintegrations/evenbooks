import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Label, Textarea } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { useCan } from '@/lib/permissions';
import { approveBill, rejectBill, submitBill, withdrawBill } from './api';
import { ApprovalChip } from './ApprovalChip';
import { APPROVAL_KEYS, useBillApprovals } from './hooks';
import { historyLabel } from './model';

/**
 * On a saved bill: its approval status, Approve / Reject for users with the "Approve bills" permission, Submit /
 * Withdraw for users who can edit bills, and the approval history. Renders nothing for bills with no approval
 * activity that don't need one.
 */
export function BillApprovalPanel({ billId }: { billId: string }) {
  const state = useBillApprovals(billId);
  const can = useCan();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  const s = state.data;
  if (!s || (!s.history.length && !s.requiresApproval)) return null;

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await queryClient.invalidateQueries({ queryKey: ['bills'] });
      toast(done);
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const pending = s.status === 'pending' && !s.opened;
  const canApprove = can('Bill', 'Approve');
  const canEdit = can('Bill', 'Edit');
  const canSubmit = !s.opened && s.requiresApproval && !pending && canEdit;

  return (
    <section aria-label="Approval" className="mb-4 rounded-md border border-border bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold">Approval</h2>
        <ApprovalChip status={s.opened && s.status === 'pending' ? null : s.status} />
        {pending ? (
          <span className="text-sm text-muted">This bill is not posted until it is approved.</span>
        ) : null}
        {!s.status && s.requiresApproval ? (
          <span className="text-sm text-muted">This bill needs approval before it is posted.</span>
        ) : null}
        <div className="ml-auto flex gap-2">
          {pending && canApprove ? (
            <>
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => void run(() => approveBill(billId), 'Bill approved and posted.')}
              >
                Approve
              </Button>
              <Button size="sm" disabled={busy} onClick={() => setRejecting(true)}>
                Reject
              </Button>
            </>
          ) : null}
          {pending && canEdit ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void run(() => withdrawBill(billId), 'Bill withdrawn from approval.')}
            >
              Withdraw
            </Button>
          ) : null}
          {canSubmit ? (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void run(() => submitBill(billId), 'Bill submitted for approval.')}
            >
              Submit for approval
            </Button>
          ) : null}
        </div>
      </div>
      <FormAlert>{error}</FormAlert>
      {s.history.length ? (
        <ol aria-label="Approval history" className="mt-2 space-y-1 text-sm">
          {s.history.map((h) => (
            <li key={h.id} className="flex gap-2">
              <span className="num w-24 shrink-0 text-muted">
                {formatDate(String(h.decidedAt ?? h.requestedAt ?? h.createdAt ?? '').slice(0, 10))}
              </span>
              <span>{historyLabel(h.status)}</span>
              {h.note ? <span className="text-muted">: {h.note}</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent
          title="Reject bill"
          description="The bill stays a draft that can be corrected and resubmitted."
        >
          <form
            noValidate
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!reason.trim()) {
                setError('Enter a reason for rejecting the bill.');
                return;
              }
              if (await run(() => rejectBill(billId, reason.trim()), 'Bill rejected.')) {
                setRejecting(false);
                setReason('');
              }
            }}
          >
            <div>
              <Label htmlFor="reject-reason">Reason</Label>
              <Textarea
                id="reject-reason"
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <FormAlert>{error}</FormAlert>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setRejecting(false)}>Cancel</Button>
              <Button variant="danger" type="submit" disabled={busy}>
                Reject bill
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export { APPROVAL_KEYS };
