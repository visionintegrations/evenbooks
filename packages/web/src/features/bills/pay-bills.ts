/**
 * Pay bills rules (spec 3.12), pure and in integer cents.
 * - Ticking a bill fills its Payment with the open balance; unticking clears it.
 * - Total payment amount = sum of payments.
 * - The engine takes one bill payment per vendor, so selected bills are grouped by vendor; each payment's
 *   amount equals the sum of its bills, so nothing turns into vendor credit.
 * - P4d: a ticked bill first uses its vendor's open vendor credits (oldest first) as "Credit applied"; the payment
 *   is the open balance less that credit. Both stay editable; credit plus payment can't pass the open balance.
 */
import type { BillPaymentLine, BillSummary, VendorCreditUse } from '@/data/types';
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

export function payBillsProblems(
  alloc: BillAllocation,
  bills: BillSummary[],
  credit: CreditAllocation = {},
  credits: OpenVendorCredit[] = [],
): string[] {
  const out: string[] = [];
  for (const b of bills) {
    const pay = alloc[b.id] ?? 0;
    const used = credit[b.id] ?? 0;
    const label = b.billNo ? `Bill ${b.billNo}` : `The bill from ${b.vendorName}`;
    if (pay < 0) out.push(`${label}: the payment can’t be negative.`);
    else if (used < 0) out.push(`${label}: the credit applied can’t be negative.`);
    else if (pay > b.balance && used === 0) out.push(`${label}: the payment is more than its open balance.`);
    else if (pay + used > b.balance)
      out.push(`${label}: the payment and the credit applied add up to more than its open balance.`);
  }
  for (const vendorId of new Set(bills.map((b) => b.vendorId))) {
    const used = bills.filter((b) => b.vendorId === vendorId).reduce((s, b) => s + (credit[b.id] ?? 0), 0);
    if (used > vendorCreditTotal(vendorId, credits)) {
      const name = bills.find((b) => b.vendorId === vendorId)?.vendorName ?? 'this vendor';
      out.push(`The credit applied for ${name} is more than their open vendor credits.`);
    }
  }
  if (!out.length && totalPayment(alloc) + totalPayment(credit) <= 0)
    out.push('Select at least one bill to pay.');
  return out;
}

// --- P4d vendor credits ------------------------------------------------------------------------------------------

/** A vendor credit with credit left to use. */
export interface OpenVendorCredit {
  id: string;
  vendorId: string;
  date: string;
  remaining: Cents;
}

/** Credit applied per bill id. */
export type CreditAllocation = Record<string, Cents>;

const creditOrder = (a: OpenVendorCredit, b: OpenVendorCredit) =>
  a.date.localeCompare(b.date) || a.id.localeCompare(b.id, undefined, { numeric: true });

/** All open credit of one vendor. */
export const vendorCreditTotal = (vendorId: string, credits: OpenVendorCredit[]): Cents =>
  credits.filter((c) => c.vendorId === vendorId).reduce((s, c) => s + Math.max(c.remaining, 0), 0);

/** A vendor's credit not yet used on other bills of this screen. */
export function creditLeft(
  vendorId: string,
  credits: OpenVendorCredit[],
  credit: CreditAllocation,
  bills: BillSummary[],
  exceptBillId?: string,
): Cents {
  const used = bills
    .filter((b) => b.vendorId === vendorId && b.id !== exceptBillId)
    .reduce((s, b) => s + Math.max(credit[b.id] ?? 0, 0), 0);
  return Math.max(vendorCreditTotal(vendorId, credits) - used, 0);
}

/**
 * Ticking (or unticking) a bill: the credit applied is the vendor's unused credit up to the open balance, and the
 * payment is the rest.
 */
export function tickBill(
  state: { pay: BillAllocation; credit: CreditAllocation },
  bill: BillSummary,
  checked: boolean,
  credits: OpenVendorCredit[],
  bills: BillSummary[],
): { pay: BillAllocation; credit: CreditAllocation } {
  if (!checked) return { pay: { ...state.pay, [bill.id]: 0 }, credit: { ...state.credit, [bill.id]: 0 } };
  const used = Math.min(creditLeft(bill.vendorId, credits, state.credit, bills, bill.id), bill.balance);
  return {
    pay: { ...state.pay, [bill.id]: bill.balance - used },
    credit: { ...state.credit, [bill.id]: used },
  };
}

/** Select all (or none), oldest bill first, so the oldest bills take the credit. */
export function tickAll(
  bills: BillSummary[],
  checked: boolean,
  credits: OpenVendorCredit[],
): { pay: BillAllocation; credit: CreditAllocation } {
  let state = { pay: {} as BillAllocation, credit: {} as CreditAllocation };
  for (const b of [...bills].sort(openBillsOrder)) state = tickBill(state, b, checked, credits, bills);
  return state;
}

/**
 * The credit applied per bill, spread over each vendor's credits oldest first, as the engine wants it: one group per
 * vendor credit with its bills.
 */
export function creditUses(
  credit: CreditAllocation,
  bills: BillSummary[],
  credits: OpenVendorCredit[],
): VendorCreditUse[] {
  const left = new Map(credits.map((c) => [c.id, Math.max(c.remaining, 0)]));
  const uses = new Map<string, { billId: string; amount: Cents }[]>();
  for (const b of [...bills].sort(openBillsOrder)) {
    let need = credit[b.id] ?? 0;
    for (const c of credits.filter((x) => x.vendorId === b.vendorId).sort(creditOrder)) {
      if (need <= 0) break;
      const take = Math.min(need, left.get(c.id) ?? 0);
      if (take <= 0) continue;
      left.set(c.id, (left.get(c.id) ?? 0) - take);
      uses.set(c.id, [...(uses.get(c.id) ?? []), { billId: b.id, amount: take }]);
      need -= take;
    }
  }
  return [...credits]
    .sort(creditOrder)
    .filter((c) => uses.has(c.id))
    .map((c) => ({ vendorCreditId: c.id, entries: uses.get(c.id)! }));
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
