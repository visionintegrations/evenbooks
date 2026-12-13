/**
 * Pay bills rules (spec 3.12), pure and in integer cents.
 * - Ticking a bill fills its Payment with the open balance; unticking clears it.
 * - Total payment amount = sum of payments.
 * - The engine takes one bill payment per vendor, so selected bills are grouped by vendor; each payment's
 *   amount equals the sum of its bills, so nothing turns into vendor credit.
 */
import type { BillPaymentLine, BillSummary } from '@/data/types';
import type { Cents } from '@/lib/money';
import { daysBetween } from '@/lib/dates';

export type BillAllocation = Record<string, Cents>;

export const toggleBill = (alloc: BillAllocation, bill: BillSummary, checked: boolean): BillAllocation => ({
  ...alloc,
  [bill.id]: checked ? bill.balance : 0,
});

export const selectAll = (bills: BillSummary[], checked: boolean): BillAllocation =>
  Object.fromEntries(bills.map((b) => [b.id, checked ? b.balance : 0]));

export const totalPayment = (alloc: BillAllocation): Cents =>
  Object.values(alloc).reduce((s, v) => s + (v > 0 ? v : 0), 0);

/** Open bills oldest due first (QBO default sort). */
export const openBillsOrder = (a: BillSummary, b: BillSummary) =>
  a.dueDate.localeCompare(b.dueDate) || a.billDate.localeCompare(b.billDate) || a.id.localeCompare(b.id);

export function payBillsProblems(alloc: BillAllocation, bills: BillSummary[]): string[] {
  const out: string[] = [];
  for (const b of bills) {
    const pay = alloc[b.id] ?? 0;
    const label = b.billNo ? `Bill ${b.billNo}` : `The bill from ${b.vendorName}`;
    if (pay < 0) out.push(`${label}: the payment can’t be negative.`);
    else if (pay > b.balance) out.push(`${label}: the payment is more than its open balance.`);
  }
  if (!out.length && totalPayment(alloc) <= 0) out.push('Select at least one bill to pay.');
  return out;
}

export function paymentLines(alloc: BillAllocation, bills: BillSummary[]): BillPaymentLine[] {
  return bills
    .filter((b) => (alloc[b.id] ?? 0) > 0)
    .map((b) => ({ billId: b.id, vendorId: b.vendorId, amount: alloc[b.id]! }));
}

/** Lines grouped by vendor, in first-seen order. */
export function groupByVendor(
  lines: BillPaymentLine[],
): { vendorId: string; lines: BillPaymentLine[]; amount: Cents }[] {
  const groups = new Map<string, BillPaymentLine[]>();
  for (const l of lines) groups.set(l.vendorId, [...(groups.get(l.vendorId) ?? []), l]);
  return [...groups].map(([vendorId, ls]) => ({
    vendorId,
    lines: ls,
    amount: ls.reduce((s, l) => s + l.amount, 0),
  }));
}

/** Bills list status (spec 4.6): Paid · Overdue n days · Partially paid · Due today · Due in n days. */
export function billStatus(
  b: BillSummary,
  today: string,
): { label: string; tone: 'danger' | 'warning' | 'positive' | 'neutral' | 'info' } {
  if (b.total > 0 && b.balance <= 0) return { label: 'Paid', tone: 'positive' };
  if (!b.open) return { label: 'Draft', tone: 'neutral' };
  const days = daysBetween(today, b.dueDate);
  if (days < 0) return { label: `Overdue ${-days} ${days === -1 ? 'day' : 'days'}`, tone: 'danger' };
  if (b.paid > 0) return { label: 'Partially paid', tone: 'info' };
  if (days === 0) return { label: 'Due today', tone: 'warning' };
  return { label: `Due in ${days} ${days === 1 ? 'day' : 'days'}`, tone: 'neutral' };
}
