/**
 * M8 P6 bill payment edit rules (design/m8-p6-find-fix.md), pure and in integer cents. A bill payment keeps no credit,
 * so its amount is the sum of the payments per bill; each is between 0 and the bill's open balance (which, for bills
 * this payment already pays, includes its own part).
 */
import type { BillPaymentBillLine } from '@/data/types';
import type { Cents } from '@/lib/money';

export type BillAllocation = Record<string, Cents>;

export function billPaymentTotal(alloc: BillAllocation): Cents {
  return Object.values(alloc).reduce((s, v) => s + (v > 0 ? v : 0), 0);
}

export function billPaymentProblems(alloc: BillAllocation, bills: BillPaymentBillLine[]): string[] {
  const problems: string[] = [];
  for (const b of bills) {
    const pay = alloc[b.id] ?? 0;
    if (pay < 0) problems.push(`Bill ${b.billNo || b.id}: payment can’t be negative.`);
    if (pay > b.balance) problems.push(`Bill ${b.billNo || b.id}: payment is more than its open balance.`);
  }
  if (billPaymentTotal(alloc) <= 0)
    problems.push('Pay at least one bill. To cancel the whole payment, void it instead.');
  return problems;
}
