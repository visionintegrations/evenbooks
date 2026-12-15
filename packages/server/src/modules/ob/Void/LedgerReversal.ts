/**
 * Evenbooks C1u (PR 2): reverses whatever is still open on a ledger reference. The reference's rows
 * are netted per (account, contact, date, currency, rate, branch, project, item, tax rate, subtype,
 * basis, cost flag, tracking) and the negation of every non-zero net is posted, so a repeated cycle (write-off ->
 * cancel -> write-off -> cancel) reverses only the open pair and earlier pairs stay as they are.
 * For a single open set of rows the result equals the A1 void reversal (`buildVoidReversal`).
 */
import * as moment from 'moment';
import type { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import {
  buildVoidReversal,
  toMilli,
  VoidSourceRow,
  VoidTrackingRow,
} from './VoidLedger';

const dateKey = (d: unknown) => moment(d as any).format('YYYY-MM-DD');

const trackingKey = (rowId: number, tracking: VoidTrackingRow[]) =>
  tracking
    .filter((t) => t.accountTransactionId === rowId)
    .map((t) => `${t.categoryId}:${t.optionId}`)
    .sort()
    .join(',');

/**
 * The exchange rate is keyed at the GL column scale (decimal 13,9), not at the 3-dp money scale, so two
 * rates that differ only past the third decimal stay apart. A reversal copies its source row's rate,
 * tax rate and subtype, so it always lands in its source's group and closes it.
 */
const rateKey = (v: unknown) => Math.round(Number(v ?? 1) * 1e9);

const netKey = (r: VoidSourceRow, tracking: VoidTrackingRow[]) =>
  [
    r.accountId,
    r.contactId ?? '',
    dateKey(r.date),
    r.currencyCode ?? '',
    rateKey(r.exchangeRate),
    r.branchId ?? '',
    r.projectId ?? '',
    r.itemId ?? '',
    r.taxRateId ?? '',
    r.transactionType ?? '',
    r.basis ?? '',
    r.costable ? 1 : 0,
    trackingKey(r.id, tracking),
  ].join('|');

export function buildOpenRowsReversal(
  rows: VoidSourceRow[],
  tracking: VoidTrackingRow[] = [],
  userId?: number | null,
): ILedgerEntry[] {
  const groups = new Map<string, { net: number; rep: VoidSourceRow }>();
  for (const r of rows) {
    const key = netKey(r, tracking);
    const g = groups.get(key) ?? { net: 0, rep: r };
    g.net += toMilli(r.debit) - toMilli(r.credit);
    // The latest row describes the open entry (number, index, tax).
    if (r.id >= g.rep.id) g.rep = r;
    groups.set(key, g);
  }
  const open: VoidSourceRow[] = [];
  for (const { net, rep } of groups.values()) {
    if (net === 0) continue;
    open.push({
      ...rep,
      date: dateKey(rep.date),
      debit: net > 0 ? net / 1000 : 0,
      credit: net < 0 ? -net / 1000 : 0,
    });
  }
  return buildVoidReversal(open, tracking, userId);
}
