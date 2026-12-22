import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from './constants';
import {
  IBankReconciliationTransactionKey,
  IBankReconciliationTransactionRow,
} from './types/BankingReconciliation.types';

type Reference = {
  referenceType: string;
  referenceId: number;
  index?: number | null;
};

/** A document's ledger line. A voided document has two rows with this key: the original and its reversal. */
export const referenceKeyOf = (row: Reference): string =>
  `${row.referenceType}:${row.referenceId}:${Number(row.index ?? 0)}`;

/** The key of one ledger row, unique within the reconciliation. */
export const ledgerRowKeyOf = (row: Reference & { id: number }): string =>
  `${referenceKeyOf(row)}:${row.id}`;

/** The stored form of a tick. The ledger row id is left out when it is not known. */
export const toTick = (tick: {
  referenceType: string;
  referenceId: number;
  index?: number | null;
  accountTransactionId?: number | null;
}): IBankReconciliationTransactionKey => ({
  referenceType: tick.referenceType,
  referenceId: tick.referenceId,
  index: Number(tick.index ?? 0),
  ...(tick.accountTransactionId
    ? { accountTransactionId: Number(tick.accountTransactionId) }
    : {}),
});

/**
 * The ledger row ids each tick stands for, in the order of `ticks`. Pass every ledger row of the
 * account for the ticked references, not only the listed ones: a row that exists but is not
 * listed must not be taken for a deleted one.
 * - A tick without a ledger row id means every row with its reference and line index.
 * - A tick whose row is gone (an edited document gets new rows) means the only row left with that
 *   key. With several rows left it stands for none, because the choice would be a guess.
 */
export function resolveTicks<
  T extends Partial<IBankReconciliationTransactionKey> & Reference,
>(
  ledgerRows: (Reference & { id: number })[],
  ticks: T[],
): { tick: T; ids: number[] }[] {
  const idsByReference = new Map<string, number[]>();
  for (const row of ledgerRows) {
    const key = referenceKeyOf(row);
    const ids = idsByReference.get(key);
    if (ids) ids.push(Number(row.id));
    else idsByReference.set(key, [Number(row.id)]);
  }
  return ticks.map((tick) => {
    const ids = idsByReference.get(referenceKeyOf(tick)) ?? [];
    if (!tick.accountTransactionId) return { tick, ids };
    const id = Number(tick.accountTransactionId);
    if (ids.includes(id)) return { tick, ids: [id] };
    return { tick, ids: ids.length === 1 ? ids : [] };
  });
}

/** The ledger row ids all the ticks stand for. */
export const tickedRowIds = (
  ledgerRows: (Reference & { id: number })[],
  ticks: (Partial<IBankReconciliationTransactionKey> & Reference)[],
): Set<number> =>
  new Set(resolveTicks(ledgerRows, ticks).flatMap(({ ids }) => ids));

/**
 * Refuses ticks sent by a screen that is out of date: a ticked document has a listed row that the
 * screen did not show, such as the reversal posted by a void in another tab. The whole document
 * counts, not only the line, because a reversal can net several lines into one row.
 */
export function assertTickedDocumentsWereShown(
  rows: Pick<
    IBankReconciliationTransactionRow,
    'accountTransactionId' | 'referenceType' | 'referenceId' | 'isChecked'
  >[],
  sentTicks: IBankReconciliationTransactionKey[],
  displayedIds: number[] = [],
): void {
  const documentOf = (row: { referenceType: string; referenceId: number }) =>
    `${row.referenceType}:${row.referenceId}`;
  const ticked = new Set(sentTicks.map(documentOf));
  const displayed = new Set(displayedIds.map(Number));
  const unseen = rows.filter(
    (row) =>
      !row.isChecked &&
      ticked.has(documentOf(row)) &&
      !displayed.has(Number(row.accountTransactionId)),
  );
  if (unseen.length > 0) {
    throw new ServiceError(
      ERRORS.BANK_RECONCILIATION_TRANSACTIONS_CHANGED,
      'One or more selected transactions have changed. Reload the reconciliation and try again.',
      { changedKeys: unseen.map(toTick) },
    );
  }
}
