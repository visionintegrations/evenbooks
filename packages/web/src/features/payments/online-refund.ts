/**
 * M7d Refund action for online payments (design/m7d-refunds-fees.md, "Web: Refund action"): pure helpers shared by
 * the Sales transactions list, the customer's transaction list and the refund dialog. Money in integer cents.
 */
import type { OnlinePayment, OnlineRefundResult } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import { formatMoney } from '@/lib/money';

const money = (c: number) => formatMoney(c, { symbol: true });

/** Online payments keyed by the received payment they settled into (rows without one are left out). */
export function onlineByPayment(list: readonly OnlinePayment[] | undefined): Map<string, OnlinePayment> {
  const map = new Map<string, OnlinePayment>();
  for (const p of list ?? []) if (p.paymentReceivedId) map.set(p.paymentReceivedId, p);
  return map;
}

export const PROVIDER_OFF_HINT =
  'The payment provider isn’t set up on this server, so refunds can’t be sent from here.';

export type RefundAction =
  { kind: 'hidden' } | { kind: 'enabled' } | { kind: 'disabled'; label: string; hint: string };

/** What a payment row's Action cell shows for an online payment (or none). */
export function refundAction(p: OnlinePayment | undefined, canRefund: boolean): RefundAction {
  if (!p || !canRefund) return { kind: 'hidden' };
  if (p.status === 'refunding')
    return {
      kind: 'disabled',
      label: 'Refund in progress',
      hint: 'A refund for this payment is on its way to the payment provider.',
    };
  if (p.refundable <= 0) return { kind: 'hidden' };
  if (!p.providerEnabled) return { kind: 'disabled', label: 'Refund', hint: PROVIDER_OFF_HINT };
  return { kind: 'enabled' };
}

/** Client-side amount check (`0 < amount <= refundable`); `amount` is null when the text isn't a money amount. */
export function refundAmountProblem(amount: number | null, refundable: number): string | null {
  if (amount === null || amount <= 0) return 'Enter an amount more than zero.';
  if (amount > refundable) return `You can refund at most ${money(refundable)}.`;
  return null;
}

/** Engine errors after which the dialog refetches the payment and shows its new balance. */
const STALE = ['PAYMENT_REFUND_EXCEEDS_BALANCE', 'PAYMENT_REFUND_IN_PROGRESS', 'PAYMENT_ALREADY_REFUNDED'];

export function refundErrorIsStale(err: unknown): boolean {
  return err instanceof ApiError && err.codes.some((c) => STALE.includes(c));
}

/** The toast after a refund was accepted. */
export function refundToast(result: OnlineRefundResult, amount: number): string {
  if (result.payment.reviewReason === 'refund_deposited' || result.refund.kind === 'none')
    return 'Refund sent. This payment is in a bank deposit, so record the refund in your books yourself.';
  if (result.refund.status === 'pending' || result.refund.status === 'requested')
    return `Refund of ${money(amount)} sent. Your books update once the payment provider confirms it.`;
  return `Refund of ${money(amount)} sent`;
}

const REFUND_STATUS: Record<string, string> = {
  requested: 'Sending',
  pending: 'Waiting for provider',
  succeeded: 'Refunded',
  failed: 'Failed',
};

/** A short status for one refund in the history list. */
export function refundStatusLabel(status: string, kind: string | null): string {
  if (status === 'succeeded' && kind === 'none') return 'Refunded, not recorded';
  return REFUND_STATUS[status] ?? status;
}

const FEE_STATUS: Record<string, string> = {
  posted: 'Recorded as an expense',
  on_deposit: 'Record it on the bank deposit',
  unknown: 'Not reported; record it yourself',
  zero: 'No fee',
  failed: 'Couldn’t be recorded; record it yourself',
  voided: 'Voided',
};

/** What happened to the provider's processing fee of this payment. */
export function feeStatusLabel(status: string | null): string {
  return status ? (FEE_STATUS[status] ?? status) : 'Not known yet';
}
