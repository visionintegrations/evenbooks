/**
 * Reconcile screen arithmetic (spec 5.3), all integer cents:
 * bank: cleared balance = beginning + cleared deposits − cleared payments (money held);
 * credit card: cleared balance = beginning + cleared charges − cleared payments and credits (amount owed).
 * difference = statement ending − cleared. `payment` is the credit side of a row, `deposit` the debit side.
 */
import type { ReconcileRow, ReconcileRowKey } from '@/data/banking/types';
import type { Cents } from '@/lib/money';

export const isCard = (accountType: string) => accountType === 'credit-card';

/** Cash accounts have no statement, so they are never offered for reconciliation. */
export const isReconcilable = (a: { accountType: string }) =>
  a.accountType === 'bank' || isCard(a.accountType);

/** The picked account while it is on offer (a link may name a cash account), otherwise the first one. */
export const pickedAccountId = (accounts: { id: string }[] | undefined, picked: string): string =>
  (accounts ? (accounts.find((a) => a.id === picked) ?? accounts[0])?.id : picked) ?? '';

/** Names of the credit side (`payments`) and the debit side (`deposits`) of the account's rows. */
export function sideLabels(accountType: string) {
  return isCard(accountType)
    ? {
        payments: 'Charges',
        deposits: 'Payments and credits',
        paymentColumn: 'Charges',
        depositColumn: 'Payments and credits',
        paymentsCleared: 'Charges cleared',
        depositsCleared: 'Payments and credits cleared',
      }
    : {
        payments: 'Payments',
        deposits: 'Deposits',
        paymentColumn: 'Payment',
        depositColumn: 'Deposit',
        paymentsCleared: 'Withdrawals cleared',
        depositsCleared: 'Deposits cleared',
      };
}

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
  accountType: string,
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
  const net = isCard(accountType) ? payments - deposits : deposits - payments;
  return { payments, deposits, paymentsCount, depositsCount, cleared: beginning + net };
}

export function checkedKeys(rows: ReconcileRow[], checked: ReadonlySet<string>): ReconcileRowKey[] {
  return rows
    .filter((r) => checked.has(r.key))
    .map(({ referenceType, referenceId, index, accountTransactionId }) => ({
      referenceType,
      referenceId,
      index,
      accountTransactionId,
    }));
}

export type ReconcileTab = 'payments' | 'deposits' | 'all';

export function rowsForTab(rows: ReconcileRow[], tab: ReconcileTab): ReconcileRow[] {
  if (tab === 'payments') return rows.filter((r) => r.payment > 0);
  if (tab === 'deposits') return rows.filter((r) => r.deposit > 0);
  return rows;
}
