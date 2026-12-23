import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Textarea } from '@/components/ui/input';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { ONLINE_REFUND_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { OnlinePayment } from '@/data/types';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { useInFlight } from '@/lib/use-in-flight';
import { useWriteLock } from '@/lib/write-lock';
import {
  feeStatusLabel,
  refundAction,
  refundAmountProblem,
  refundErrorIsStale,
  refundStatusLabel,
  refundToast,
} from './online-refund';
import { PaymentFeeDialog } from './PaymentFeeDialog';

const money = (c: number) => formatMoney(c, { symbol: true });
const REASON_MAX = 500;

/**
 * The Refund action of a payment row backed by an online payment (M7d). Renders nothing for other payments or when
 * the user's role can't undo money received (`PaymentReceive` Delete, as the engine checks).
 */
export function OnlineRefundAction({ payment }: { payment: OnlinePayment | undefined }) {
  const locked = useWriteLock();
  const can = useCan();
  const [open, setOpen] = useState(false);
  const action = refundAction(payment, can('PaymentReceive', 'Delete'));
  if (action.kind === 'hidden' || !payment) return null;
  if (action.kind === 'disabled')
    return (
      <span title={action.hint}>
        <button
          type="button"
          disabled
          className="text-sm font-medium text-subtle"
          aria-description={action.hint}
        >
          {action.label}
        </button>
      </span>
    );
  // The dialog is portaled, but React events still bubble through the component tree: stop them here so a click
  // or key press inside the dialog never reaches the table row's open-on-click handler.
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <span onClick={stop} onKeyDown={stop}>
      <button
        hidden={locked}
        type="button"
        className="text-sm font-medium text-primary hover:underline"
        onClick={() => setOpen(true)}
      >
        Refund
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? <RefundOnlinePaymentDialog payment={payment} onDone={() => setOpen(false)} /> : null}
      </Dialog>
    </span>
  );
}

/** Refund online payment: full (the default) or partial, with the payment's refunds so far and its processing fee. */
export function RefundOnlinePaymentDialog({
  payment: initial,
  onDone,
}: {
  payment: OnlinePayment;
  onDone: () => void;
}) {
  const locked = useWriteLock();
  const queryClient = useQueryClient();
  const toast = useToast();
  const refunds = useQuery(q.onlineRefunds(initial.id));
  const fees = useQuery(q.onlineFees(initial.id));
  const [payment, setPayment] = useState(initial);
  const [amountText, setAmountText] = useState(formatMoney(initial.refundable));
  const [reason, setReason] = useState('');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [feeOpen, setFeeOpen] = useState(false);
  const can = useCan();

  const invalidate = () =>
    Promise.all(ONLINE_REFUND_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

  const amount = amountText.trim() ? parseMoney(amountText) : null;
  const providerOff = !payment.providerEnabled;
  const inProgress = payment.status === 'refunding';

  const inFlight = useInFlight();
  const submit = inFlight(async () => {
    setServerError(null);
    const problem = refundAmountProblem(amount, payment.refundable);
    setAmountError(problem);
    if (problem || amount === null) return;
    try {
      const result = await ds().refundOnlinePayment(payment.id, { amount, reason: reason.trim() });
      await invalidate();
      toast(refundToast(result, amount));
      onDone();
    } catch (err) {
      if (refundErrorIsStale(err)) {
        // The balance moved (another refund, or one in flight): show the new numbers.
        await invalidate();
        const fresh = (await ds().onlinePayments()).find((p) => p.id === payment.id);
        if (fresh) {
          setPayment(fresh);
          setAmountText(formatMoney(fresh.refundable));
        }
        void refunds.refetch();
      }
      const fieldMessage = err instanceof ApiError ? err.fieldErrors.amount : undefined;
      if (fieldMessage) setAmountError(fieldMessage);
      else setServerError(errorMessage(err));
    }
  });

  const fee = (fees.data ?? []).find((f) => !f.voided);
  const label = amount !== null && amount > 0 ? `Refund ${money(amount)}` : 'Refund';

  return (
    <DialogContent title="Refund online payment" className="w-[min(560px,94vw)]">
      <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
        <dt className="text-muted">Received</dt>
        <dd className="num text-right">{money(payment.received)}</dd>
        <dt className="text-muted">Already refunded</dt>
        <dd className="num text-right">{money(payment.refunded)}</dd>
        <dt className="font-medium">Can still refund</dt>
        <dd className="num text-right font-semibold" data-testid="refundable">
          {money(payment.refundable)}
        </dd>
        <dt className="text-muted">Processing fee</dt>
        <dd className="text-right">
          {fee ? <span className="num">{money(fee.amount)}</span> : null}
          <span className="ml-2 text-xs text-muted">{feeStatusLabel(payment.feeStatus)}</span>
          {fee && can('PaymentReceive', 'Delete') ? (
            <button
              hidden={locked}
              type="button"
              className="ml-2 text-xs font-medium text-primary hover:underline"
              onClick={() => setFeeOpen(true)}
            >
              Void fee
            </button>
          ) : null}
          <Dialog open={feeOpen} onOpenChange={setFeeOpen}>
            {feeOpen ? <PaymentFeeDialog intentId={payment.id} onDone={() => setFeeOpen(false)} /> : null}
          </Dialog>
        </dd>
      </dl>

      <div className="mt-4 grid grid-cols-[10rem_1fr] gap-4">
        <div>
          <Label htmlFor="online-refund-amount">Amount</Label>
          <Input
            id="online-refund-amount"
            inputMode="decimal"
            className="num text-right"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            aria-invalid={amountError ? true : undefined}
          />
          {amountError ? <p className="mt-1 text-xs text-danger">{amountError}</p> : null}
        </div>
        <div>
          <Label htmlFor="online-refund-reason">Reason (optional)</Label>
          <Textarea
            id="online-refund-reason"
            rows={2}
            maxLength={REASON_MAX}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">
        The money goes back to the customer’s card or bank account. This can’t be undone here.
      </p>

      <h3 className="mt-4 text-sm font-semibold">Refunds so far</h3>
      {refunds.isPending ? (
        <Loading label="Loading refunds…" />
      ) : (refunds.data ?? []).length === 0 ? (
        <p className="mt-1 text-sm text-muted">No refunds yet.</p>
      ) : (
        <table className="mt-1 w-full border-collapse text-sm" aria-label="Refunds so far">
          <thead>
            <tr className="border-b border-border text-left text-xs font-semibold uppercase tracking-wide text-muted">
              <th className="py-1.5">Date</th>
              <th className="px-2">Status</th>
              <th className="px-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {(refunds.data ?? []).map((r) => (
              <tr key={r.id} className="border-b border-border last:border-b-0">
                <td className="num py-1.5">
                  {r.refundDate
                    ? formatDate(r.refundDate)
                    : r.createdAt
                      ? formatDate(r.createdAt.slice(0, 10))
                      : '—'}
                  {r.source === 'provider' ? (
                    <span className="ml-1 text-xs text-muted">(from provider)</span>
                  ) : null}
                </td>
                <td className="px-2">{refundStatusLabel(r.status, r.kind)}</td>
                <td className="num px-2 text-right">{money(r.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="mt-3">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button
          variant="primary"
          onClick={() => void submit()}
          disabled={providerOff || inProgress || payment.refundable <= 0}
          title={providerOff ? 'The payment provider isn’t set up on this server.' : undefined}
        >
          {inProgress ? 'Refund in progress' : label}
        </Button>
      </div>
    </DialogContent>
  );
}
