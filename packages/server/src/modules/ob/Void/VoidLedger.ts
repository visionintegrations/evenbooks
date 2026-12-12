/**
 * Evenbooks (A1): builds the reversing ledger entries for a voided document.
 * Reversal rows keep the original reference, date, currency, contact and tracking
 * categories, swap debit and credit, and carry the note `Voided`. Cost rows (`costable`,
 * e.g. COGS and cash-basis payment cost) are reversed too and the reversal stays
 * `costable`: the engine's cost recompute deletes every costable row from a date onward,
 * so it removes an original and its reversal (same date) together, then rewrites from the
 * zeroed document. Before and after any recompute the voided document nets to zero.
 */
import type { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';

export const VOID_NOTE = 'Voided';

export interface VoidSourceRow {
  id: number;
  accountId: number;
  credit: number | string | null;
  debit: number | string | null;
  date: any;
  referenceType: string;
  referenceId: number;
  transactionType?: string | null;
  transactionNumber?: string | null;
  referenceNumber?: string | null;
  contactId?: number | null;
  currencyCode?: string | null;
  exchangeRate?: number | string | null;
  index?: number | null;
  indexGroup?: number | null;
  branchId?: number | null;
  projectId?: number | null;
  itemId?: number | null;
  taxRateId?: number | null;
  taxRate?: number | string | null;
  basis?: any;
  costable?: boolean | number | null;
  userId?: number | null;
  account?: { accountNormal: string } | null;
}

export interface VoidTrackingRow {
  accountTransactionId: number;
  categoryId: number;
  optionId: number;
}

/** Fixed-point (3 decimals, the GL column scale) to avoid float drift. */
export const toMilli = (v: unknown): number =>
  Math.round(Number(v || 0) * 1000);

export function buildVoidReversal(
  rows: VoidSourceRow[],
  tracking: VoidTrackingRow[] = [],
  userId?: number | null,
): ILedgerEntry[] {
  return rows
    .filter((r) => toMilli(r.debit) !== 0 || toMilli(r.credit) !== 0)
    .map((r) => {
      const trackingCategories = tracking
        .filter((t) => t.accountTransactionId === r.id)
        .map(({ categoryId, optionId }) => ({ categoryId, optionId }));
      return {
        // Swap sides.
        debit: toMilli(r.credit) / 1000,
        credit: toMilli(r.debit) / 1000,
        currencyCode: r.currencyCode,
        exchangeRate: Number(r.exchangeRate ?? 1),
        accountId: r.accountId,
        accountNormal: r.account?.accountNormal,
        contactId: r.contactId ?? undefined,
        date: r.date,
        transactionType: r.referenceType,
        transactionSubType: r.transactionType ?? undefined,
        transactionId: r.referenceId,
        transactionNumber: r.transactionNumber ?? undefined,
        referenceNumber: r.referenceNumber ?? undefined,
        index: r.index ?? 1,
        indexGroup: r.indexGroup ?? undefined,
        note: VOID_NOTE,
        userId: userId ?? r.userId ?? undefined,
        itemId: r.itemId ?? undefined,
        branchId: r.branchId ?? undefined,
        projectId: r.projectId ?? undefined,
        taxRateId: r.taxRateId ?? undefined,
        taxRate: r.taxRate == null ? undefined : Number(r.taxRate),
        basis: r.basis ?? null,
        costable: !!r.costable,
        trackingCategories: trackingCategories.length
          ? trackingCategories
          : undefined,
      } as ILedgerEntry;
    });
}

/** Debit and credit totals in milli-units. */
export function ledgerTotalsMilli(
  entries: Array<{ debit: unknown; credit: unknown }>,
) {
  return entries.reduce<{ debit: number; credit: number }>(
    (acc, e) => ({
      debit: acc.debit + toMilli(e.debit),
      credit: acc.credit + toMilli(e.credit),
    }),
    { debit: 0, credit: 0 },
  );
}

export function isBalanced(
  entries: Array<{ debit: unknown; credit: unknown }>,
): boolean {
  const t = ledgerTotalsMilli(entries);
  return t.debit === t.credit;
}
