/**
 * Receive payment rules (spec 3.4), pure and in integer cents.
 * - Entering Amount received applies it to open invoices, oldest due date first.
 * - Ticking a row fills its Payment with the open balance; unticking clears it.
 * - Amount to apply = sum of payments; Amount to credit = amount received − amount to apply (kept as credit).
 */
import type { Cents } from '@/lib/money';
import type { OpenInvoice } from '@/data/types';

export type Allocation = Record<string, Cents>;

const oldestFirst = (a: OpenInvoice, b: OpenInvoice) =>
  a.dueDate.localeCompare(b.dueDate) ||
  a.invoiceDate.localeCompare(b.invoiceDate) ||
  a.id.localeCompare(b.id);

/** Spread an amount over the invoices, oldest first, never above an invoice's open balance. */
export function autoApply(amount: Cents, invoices: OpenInvoice[]): Allocation {
  let left = Math.max(amount, 0);
  const out: Allocation = {};
  for (const inv of [...invoices].sort(oldestFirst)) {
    const pay = Math.min(left, inv.balance);
    out[inv.id] = pay;
    left -= pay;
  }
  return out;
}

export function toggleRow(alloc: Allocation, inv: OpenInvoice, checked: boolean): Allocation {
  return { ...alloc, [inv.id]: checked ? inv.balance : 0 };
}

export interface PaymentTotals {
  amountToApply: Cents;
  amountToCredit: Cents;
}

export function paymentTotals(amountReceived: Cents, alloc: Allocation): PaymentTotals {
  const amountToApply = Object.values(alloc).reduce((s, v) => s + (v > 0 ? v : 0), 0);
  return { amountToApply, amountToCredit: amountReceived - amountToApply };
}

/** Problems that block saving; empty when the payment is valid. */
export function paymentProblems(
  amountReceived: Cents,
  alloc: Allocation,
  invoices: OpenInvoice[],
): { field: 'amount' | 'entries'; message: string }[] {
  const problems: { field: 'amount' | 'entries'; message: string }[] = [];
  const { amountToApply, amountToCredit } = paymentTotals(amountReceived, alloc);
  for (const inv of invoices) {
    const pay = alloc[inv.id] ?? 0;
    if (pay < 0)
      problems.push({ field: 'entries', message: `Invoice ${inv.invoiceNo}: payment can’t be negative.` });
    if (pay > inv.balance)
      problems.push({
        field: 'entries',
        message: `Invoice ${inv.invoiceNo}: payment is more than its open balance.`,
      });
  }
  if (amountReceived <= 0 && amountToApply <= 0)
    problems.push({ field: 'amount', message: 'Enter the amount received or select an invoice.' });
  if (amountToCredit < 0)
    problems.push({
      field: 'amount',
      message: 'The payments applied are more than the amount received.',
    });
  return problems;
}
