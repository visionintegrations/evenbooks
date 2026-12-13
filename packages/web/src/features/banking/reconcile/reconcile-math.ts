/**
 * Reconcile screen arithmetic (spec 5.3), all integer cents:
 * cleared balance = beginning + cleared deposits − cleared payments; difference = statement ending − cleared.
 */
import type { ReconcileRow, ReconcileRowKey } from '@/data/banking/types';
import type { Cents } from '@/lib/money';

export interface ClearedTotals {
  paymentsCount: number;
  payments: Cents;
  depositsCount: number;
  deposits: Cents;
  cleared: Cents;
}

export function clearedTotals(
  rows: ReconcileRow[],
  checked: ReadonlySet<string>,
  beginning: Cents,
): ClearedTotals {
  let payments = 0;
  let deposits = 0;
  let paymentsCount = 0;
  let depositsCount = 0;
  for (const r of rows) {
    if (!checked.has(r.key)) continue;
    if (r.payment) {
      payments += r.payment;
      paymentsCount += 1;
    }
    if (r.deposit) {
      deposits += r.deposit;
      depositsCount += 1;
    }
  }
  return { payments, deposits, paymentsCount, depositsCount, cleared: beginning + deposits - payments };
}

export function checkedKeys(rows: ReconcileRow[], checked: ReadonlySet<string>): ReconcileRowKey[] {
  return rows
    .filter((r) => checked.has(r.key))
    .map(({ referenceType, referenceId, index }) => ({ referenceType, referenceId, index }));
}

export type ReconcileTab = 'payments' | 'deposits' | 'all';

export function rowsForTab(rows: ReconcileRow[], tab: ReconcileTab): ReconcileRow[] {
  if (tab === 'payments') return rows.filter((r) => r.payment > 0);
  if (tab === 'deposits') return rows.filter((r) => r.deposit > 0);
  return rows;
}
