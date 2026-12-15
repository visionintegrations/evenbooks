/**
 * Receive payment rules (spec 3.4), pure and in integer cents.
 * - Entering Amount received applies it to open invoices, oldest due date first.
 * - Ticking a row fills its Payment with the open balance; unticking clears it.
 * - Amount to apply = sum of payments; Amount to credit = amount received − amount to apply (kept as credit).
 * - P4d: credits used (credit memos, unapplied payments) count toward Amount to apply like money received;
 *   `allocateCredits` splits each invoice's Payment into the credits' part (oldest credit, oldest invoice first)
 *   and the cash part.
 */
import type { Cents } from '@/lib/money';
import type { CreditUse, OpenCredit } from '@/data/sales-forms';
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
  /** Credits used toward Amount to apply (P4d); 0 without credits. */
  creditsUsed?: Cents;
}

export function paymentTotals(
  amountReceived: Cents,
  alloc: Allocation,
  creditsUsed: Cents = 0,
): PaymentTotals {
  const amountToApply = Object.values(alloc).reduce((s, v) => s + (v > 0 ? v : 0), 0);
  const amountToCredit = amountReceived + creditsUsed - amountToApply;
  return creditsUsed ? { amountToApply, amountToCredit, creditsUsed } : { amountToApply, amountToCredit };
}

/** Problems that block saving; empty when the payment is valid. */
export function paymentProblems(
  amountReceived: Cents,
  alloc: Allocation,
  invoices: OpenInvoice[],
  creditsUsed: Cents = 0,
): { field: 'amount' | 'entries'; message: string }[] {
  const problems: { field: 'amount' | 'entries'; message: string }[] = [];
  const { amountToApply, amountToCredit } = paymentTotals(amountReceived, alloc, creditsUsed);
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
  if (creditsUsed > amountToApply)
    problems.push({
      field: 'entries',
      message:
        'The credits used are more than the invoice payments. Select more invoices or use less credit.',
    });
  else if (amountToCredit < 0)
    problems.push({
      field: 'amount',
      message: creditsUsed
        ? 'The payments applied are more than the amount received plus the credits used.'
        : 'The payments applied are more than the amount received.',
    });
  return problems;
}

/** A credit's key in the Credits grid (a credit memo and a payment can share an id). */
export const creditKey = (c: Pick<OpenCredit, 'kind' | 'id'>) => `${c.kind}:${c.id}`;

/** Problems with the Amount used per credit; empty when every amount fits its open balance. */
export function creditProblems(used: Record<string, Cents>, credits: OpenCredit[]): string[] {
  const out: string[] = [];
  for (const c of credits) {
    const u = used[creditKey(c)] ?? 0;
    const label = `${c.kind === 'credit-memo' ? 'Credit memo' : 'Payment'} ${c.number}`.trim();
    if (Number.isNaN(u)) out.push(`${label}: enter a valid amount.`);
    else if (u < 0) out.push(`${label}: the amount used can’t be negative.`);
    else if (u > c.remaining) out.push(`${label}: the amount used is more than its open balance.`);
  }
  return out;
}

/**
 * Splits the invoice payments between the credits used and the money received: credits are used in the order
 * given (oldest first), each filling the invoices oldest first; what is left on each invoice is the cash part.
 * Credit beyond the invoice payments is not placed (`paymentProblems` refuses that before saving).
 */
export function allocateCredits(
  credits: { credit: OpenCredit; amount: Cents }[],
  alloc: Allocation,
  invoices: OpenInvoice[],
): { uses: CreditUse[]; cash: Allocation } {
  const order = [...invoices].sort(oldestFirst);
  const room: Allocation = Object.fromEntries(order.map((i) => [i.id, Math.max(alloc[i.id] ?? 0, 0)]));
  const uses: CreditUse[] = [];
  for (const { credit, amount } of credits) {
    let left = Math.max(amount, 0);
    const entries: CreditUse['entries'] = [];
    for (const inv of order) {
      if (left <= 0) break;
      const take = Math.min(left, room[inv.id] ?? 0);
      if (take <= 0) continue;
      entries.push({ invoiceId: inv.id, amount: take });
      room[inv.id] = (room[inv.id] ?? 0) - take;
      left -= take;
    }
    if (entries.length) uses.push({ kind: credit.kind, creditId: credit.id, entries });
  }
  return { uses, cash: room };
}

/** Ticking a credit uses its open balance, but never more than the open invoices can still take. */
export function creditToUse(credit: OpenCredit, otherCreditsUsed: Cents, invoices: OpenInvoice[]): Cents {
  const open = invoices.reduce((s, i) => s + i.balance, 0);
  return Math.max(Math.min(credit.remaining, open - otherCreditsUsed), 0);
}
