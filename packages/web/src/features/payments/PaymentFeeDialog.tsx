/**
 * M7e: open and void the processing fee of an online payment (design/m7e-portal-finish.md section 2). Voiding
 * reverses the fee in the books on its original date; the provider keeps the fee. Money in integer cents.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Label, Textarea } from '@/components/ui/input';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { OnlineFee, OnlinePayment } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { useInFlight } from '@/lib/use-in-flight';

const REASON_MAX = 500;
const money = (c: number) => formatMoney(c, { symbol: true });

/** True when the payment has a fee document (posted or already voided) that can be opened. */
export function hasFeeDocument(p: OnlinePayment | undefined): boolean {
  return Boolean(p && (p.feeStatus === 'posted' || p.feeStatus === 'voided'));
}

const GENERIC = 'We couldn’t void the fee. Try again in a moment.';
const VOID_ERRORS: Record<string, string> = {
  PAYMENT_FEE_PERIOD_CLOSED:
    'The fee is in a closed period. Record a journal entry in an open period to undo it instead.',
  PAYMENT_FEE_RECONCILED:
    'The fee is part of a bank reconciliation. Undo that reconciliation first, then void the fee.',
  PAYMENT_FEE_MATCHED: 'The fee is matched to a bank transaction. Undo that match first, then void the fee.',
};

/** The message for a refused void; `null` for "already voided" (the dialog refetches instead). */
export function feeVoidError(err: unknown): string | null {
  if (!(err instanceof ApiError)) return GENERIC;
  if (err.codes.includes('PAYMENT_FEE_ALREADY_VOIDED')) return null;
  for (const code of err.codes) if (VOID_ERRORS[code]) return VOID_ERRORS[code];
  return GENERIC;
}

/** The fee to show: the live one, else the most recent voided one. */
const pickFee = (fees: readonly OnlineFee[] | undefined) =>
  (fees ?? []).find((f) => !f.voided) ?? (fees ?? [])[(fees ?? []).length - 1];

/**
 * "Processing fee" row action for an online payment with a fee document, shown even after a full refund (when the
 * Refund action is gone). Anyone who sees the row can open the fee; voiding needs `PaymentReceive` Delete.
 */
export function PaymentFeeAction({ payment }: { payment: OnlinePayment | undefined }) {
  const [open, setOpen] = useState(false);
  if (!payment || !hasFeeDocument(payment)) return null;
  // Portaled dialog events still bubble through React: keep them off the table row's open-on-click handler.
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <span onClick={stop} onKeyDown={stop}>
      <button
        type="button"
        className="text-sm font-medium text-primary hover:underline"
        onClick={() => setOpen(true)}
      >
        Processing fee
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? <PaymentFeeDialog intentId={payment.id} onDone={() => setOpen(false)} /> : null}
      </Dialog>
    </span>
  );
}

/** Fee details, and for a permitted user an optional reason and a Void fee button. Render inside a `<Dialog>`. */
export function PaymentFeeDialog({ intentId, onDone }: { intentId: string; onDone: () => void }) {
  const can = useCan();
  const canVoid = can('PaymentReceive', 'Delete');
  const queryClient = useQueryClient();
  const toast = useToast();
  const fees = useQuery(q.onlineFees(intentId));
  const accounts = useQuery(q.accounts());
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fee = pickFee(fees.data);
  const accountName = fee?.feeAccountId
    ? accounts.data?.find((a) => a.id === fee.feeAccountId)?.name
    : undefined;

  const invalidate = () =>
    Promise.all(
      [q.onlineFees(intentId), q.onlinePayments(), q.onlineFeePayments()].map(({ queryKey }) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );

  const inFlight = useInFlight();
  const submit = inFlight(async () => {
    if (!fee) return;
    setError(null);
    try {
      await ds().voidOnlineFee(fee.id, reason.trim());
      await invalidate();
      toast('Processing fee voided');
      onDone();
    } catch (err) {
      const message = feeVoidError(err);
      // Already voided elsewhere: show the fee as it is now.
      if (message === null) await invalidate();
      setError(message);
    }
  });

  return (
    <DialogContent title="Processing fee" className="w-[min(480px,94vw)]">
      {fees.isPending ? (
        <Loading label="Loading the fee…" />
      ) : !fee ? (
        <p className="text-sm text-muted">This payment has no processing fee in your books.</p>
      ) : (
        <>
          <dl className="grid grid-cols-[8rem_1fr] gap-y-1 text-sm">
            <dt className="text-muted">Amount</dt>
            <dd className="num" data-testid="fee-amount">
              {money(fee.amount)}
            </dd>
            <dt className="text-muted">Date</dt>
            <dd className="num">{formatDate(fee.feeDate)}</dd>
            {accountName ? (
              <>
                <dt className="text-muted">Account</dt>
                <dd>{accountName}</dd>
              </>
            ) : null}
            <dt className="text-muted">Status</dt>
            <dd data-testid="fee-status">
              {fee.voided
                ? fee.voidedAt
                  ? `Voided on ${formatDate(fee.voidedAt.slice(0, 10))}`
                  : 'Voided'
                : 'Recorded as an expense'}
            </dd>
            {fee.voided && fee.voidReason ? (
              <>
                <dt className="text-muted">Reason</dt>
                <dd>{fee.voidReason}</dd>
              </>
            ) : null}
          </dl>
          {canVoid && !fee.voided ? (
            <div className="mt-4">
              <Label htmlFor="fee-void-reason">Reason (optional)</Label>
              <Textarea
                id="fee-void-reason"
                rows={2}
                maxLength={REASON_MAX}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <p className="mt-2 text-xs text-muted">
                Voiding takes the fee back out of your books on the date it was recorded. The payment provider
                still keeps the fee.
              </p>
            </div>
          ) : null}
        </>
      )}
      <div className="mt-3">
        <FormAlert>{error}</FormAlert>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onDone}>{canVoid && fee && !fee.voided ? 'Cancel' : 'Done'}</Button>
        {canVoid && fee && !fee.voided ? (
          <Button variant="danger" onClick={() => void submit()}>
            Void fee
          </Button>
        ) : null}
      </div>
    </DialogContent>
  );
}
