/** Evenbooks C1 reconcile helpers (pure, unit-tested). */

import { reconciliationMovement } from '@/modules/BankingReconciliation/reconciliationSign';
import { fromMilli, toMilli } from './money';

export interface RefRow {
  referenceType: string;
  referenceId: number;
}

export interface DraftKey extends RefRow {
  index?: number | null;
}

/** `${referenceType}:${referenceId}`: one source document. */
export const refOf = (r: RefRow) =>
  `${r.referenceType}:${Number(r.referenceId)}`;

/**
 * Documents to leave out of the reconciliation report's uncleared lists (QuickBooks hides voided
 * items): voided documents whose rows (the original and its same-date reversal, net zero) are
 * neither cleared nor reconciled. If any row of a voided document is cleared, all its rows stay, so
 * the cleared balance and the register still tie out.
 */
export function hiddenVoidedRefs<T extends RefRow>(
  rows: T[],
  voidedRefs: Set<string>,
  isClearedOrReconciled: (row: T) => boolean,
): Set<string> {
  const hidden = new Set<string>();
  const kept = new Set<string>();
  for (const r of rows) {
    const ref = refOf(r);
    if (!voidedRefs.has(ref)) continue;
    if (isClearedOrReconciled(r)) kept.add(ref);
    else hidden.add(ref);
  }
  for (const ref of kept) hidden.delete(ref);
  return hidden;
}

/** What a ledger line adds to its account's statement balance, in thousandths. */
export const movementMilli = (
  accountType: string,
  row: { debit?: number | null; credit?: number | null },
): number =>
  reconciliationMovement(accountType, {
    debit: toMilli(row.debit),
    credit: toMilli(row.credit),
  });

/** Splits a reconcile draft into the ticks to keep and the ticks of the given document. */
export function untickReference<T extends DraftKey>(
  draft: T[] | null | undefined,
  referenceType: string,
  referenceId: number,
): { kept: T[]; removed: T[] } {
  const kept: T[] = [];
  const removed: T[] = [];
  for (const k of draft || []) {
    if (
      k.referenceType === referenceType &&
      Number(k.referenceId) === Number(referenceId)
    ) {
      removed.push(k);
    } else {
      kept.push(k);
    }
  }
  return { kept, removed };
}

/**
 * Stored totals of an in-progress reconciliation after ticks change. `deltaMilli` is the net
 * (debit - credit) of the bank-account ledger rows ticked (positive) or unticked (pass the negative).
 * The difference is ending balance - cleared balance; with no ending balance yet it stays as stored.
 */
export function draftTotalsAfter(
  rec: { clearedBalance: unknown; endingBalance: unknown; difference: unknown },
  deltaMilli: number,
): { clearedBalance: number; difference: number } {
  const cleared = toMilli(rec.clearedBalance) + deltaMilli;
  return {
    clearedBalance: fromMilli(cleared),
    difference:
      rec.endingBalance == null
        ? Number(rec.difference)
        : fromMilli(toMilli(rec.endingBalance) - cleared),
  };
}

/** Friendly names of engine reference types (QuickBooks vocabulary), shared by match labels and reports. */
export const REFERENCE_TYPE_LABELS: Record<string, string> = {
  SaleInvoice: 'Invoice',
  PaymentReceive: 'Payment',
  Bill: 'Bill',
  BillPayment: 'Bill payment',
  Expense: 'Expense',
  ManualJournal: 'Journal entry',
  CashflowTransaction: 'Bank transaction',
  BankDeposit: 'Deposit',
  CreditCardCredit: 'Credit card credit',
  BankFeedPosting: 'Bank feed',
  CreditNote: 'Credit memo',
  VendorCredit: 'Vendor credit',
  SaleReceipt: 'Sales receipt',
  RefundCreditNote: 'Refund',
  RefundVendorCredit: 'Vendor refund',
};

/** "Invoice INV-2001"; the type alone when there is no number. */
export function matchDocumentLabel(
  referenceType: string,
  number: string | null,
): string {
  const type =
    REFERENCE_TYPE_LABELS[referenceType] ??
    referenceType.replace(/([a-z])([A-Z])/g, '$1 $2');
  return number ? `${type} ${number}` : type;
}
