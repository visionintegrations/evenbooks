/**
 * Evenbooks (B4): the virtual year-end closing entry (docs/evenbooks/design/b4-year-end-close.md).
 *
 * The Balance Sheet builds its figures from per-account debit/credit sums. For each fiscal-year start F we add, in
 * memory only, one balanced entry dated F that reverses every income and expense account's activity in the fiscal
 * year that ended the day before F, with the total going to Retained Earnings. Nothing is posted.
 */
import {
  addDaysIso,
  fiscalYearContaining,
  fiscalYearStartsBetween,
  toIsoDay,
} from './FiscalYear';
import { fromMilli, toMilli } from './fixed';

/** Injection token for the engine's BalanceSheetRepository (optional, so the engine runs without `ob`). */
export const BALANCE_SHEET_YEAR_END_HOOK = 'OB_BALANCE_SHEET_YEAR_END_HOOK';

export const RETAINED_EARNINGS_SLUG = 'retained-earnings';
const PROFIT_AND_LOSS_PARENT_TYPES = new Set(['income', 'expense']);

/** One aggregated row of `statementTransactionsQuery` (sumationCreditDebit, optionally grouped by date). */
export interface StatementRow {
  accountId: number;
  credit: unknown;
  debit: unknown;
  date?: string;
  account?: unknown;
  [key: string]: unknown;
}

export interface YearEndAccount {
  id: number;
  slug?: string | null;
  accountParentType?: string | null;
  accountNormal?: string;
}

export interface StatementRowsContext {
  /** Present for date-period (grouped) queries. */
  fromDate?: unknown;
  toDate: unknown;
  /** 'day' | 'month' | 'year' for grouped queries; undefined for a closing total. */
  groupBy?: string;
  /** Every account of the tenant (the repository's `accounts`). */
  accounts: YearEndAccount[];
  /** Unadjusted closing totals through a date (same basis/branch filters as the report). */
  closingTotals: (toDate: string) => Promise<StatementRow[]>;
  /** Optional cache owned by the caller (one per report request) for lookups the hook would otherwise repeat. */
  memo?: Map<string, Promise<unknown>>;
}

/** The hook the engine's BalanceSheetRepository calls. */
export interface BalanceSheetYearEndHook {
  adjustStatementRows(
    rows: StatementRow[],
    ctx: StatementRowsContext,
  ): Promise<StatementRow[]>;
}

/** credit − debit per income/expense account, in thousandths. */
export function profitAndLossNet(
  rows: StatementRow[],
  pnlIds: Set<number>,
): Map<number, bigint> {
  const net = new Map<number, bigint>();
  for (const r of rows) {
    if (!pnlIds.has(r.accountId)) continue;
    net.set(
      r.accountId,
      (net.get(r.accountId) ?? 0n) + toMilli(r.credit) - toMilli(r.debit),
    );
  }
  return net;
}

/** Balanced rows that zero each account's `net` into Retained Earnings. Empty when there is nothing to close. */
export function closingRows(
  net: Map<number, bigint>,
  accountsById: Map<number, YearEndAccount>,
  retainedEarnings: YearEndAccount,
  date?: string,
): StatementRow[] {
  const rows: StatementRow[] = [];
  let total = 0n;
  for (const [accountId, n] of net) {
    if (n === 0n) continue;
    total += n;
    rows.push(
      virtualRow(
        accountId,
        accountsById.get(accountId),
        n > 0n ? 0n : -n,
        n > 0n ? n : 0n,
        date,
      ),
    );
  }
  if (rows.length === 0) return rows;
  if (total !== 0n) {
    rows.push(
      virtualRow(
        retainedEarnings.id,
        retainedEarnings,
        total > 0n ? total : 0n,
        total > 0n ? 0n : -total,
        date,
      ),
    );
  }
  return rows;
}

function virtualRow(
  accountId: number,
  account: YearEndAccount | undefined,
  credit: bigint,
  debit: bigint,
  date?: string,
): StatementRow {
  return {
    accountId,
    account,
    credit: fromMilli(credit),
    debit: fromMilli(debit),
    ...(date !== undefined ? { date } : {}),
    obYearEndClosing: true,
  };
}

/** The key `groupByDateFormat` gives a date: day 'YYYY-MM-DD', month 'YYYY-MM', year 'YYYY'. */
export function groupKey(iso: string, groupBy: string): string {
  if (groupBy === 'year') return iso.slice(0, 4);
  if (groupBy === 'day') return iso.slice(0, 10);
  return iso.slice(0, 7);
}

/** Appends the virtual closing rows to a Balance Sheet statement query result. */
export async function adjustStatementRows(
  rows: StatementRow[],
  ctx: StatementRowsContext,
  startMonth: number,
): Promise<StatementRow[]> {
  const retainedEarnings = ctx.accounts.find(
    (a) => a.slug === RETAINED_EARNINGS_SLUG,
  );
  if (!retainedEarnings) return rows;
  const accountsById = new Map(ctx.accounts.map((a) => [a.id, a]));
  const pnlIds = new Set(
    ctx.accounts
      .filter((a) =>
        PROFIT_AND_LOSS_PARENT_TYPES.has(String(a.accountParentType)),
      )
      .map((a) => a.id),
  );

  const cache = new Map<string, Promise<Map<number, bigint>>>();
  const netThrough = (iso: string) => {
    if (!cache.has(iso)) {
      cache.set(
        iso,
        ctx.closingTotals(iso).then((r) => profitAndLossNet(r, pnlIds)),
      );
    }
    return cache.get(iso)!;
  };

  const toDate = toIsoDay(ctx.toDate);
  if (ctx.groupBy === undefined) {
    // Closing total through toDate: everything before this fiscal year is closed.
    const currentStart = fiscalYearContaining(toDate, startMonth).from;
    const net = await netThrough(addDaysIso(currentStart, -1));
    return rows.concat(closingRows(net, accountsById, retainedEarnings));
  }

  // Grouped periods [fromDate, toDate]: one entry per fiscal-year start inside the range, closing that year only.
  const fromDate = toIsoDay(ctx.fromDate ?? toDate);
  const extra: StatementRow[] = [];
  for (const start of fiscalYearStartsBetween(fromDate, toDate, startMonth)) {
    const yearEnd = addDaysIso(start, -1);
    const yearStart = fiscalYearContaining(yearEnd, startMonth).from;
    const [through, before] = await Promise.all([
      netThrough(yearEnd),
      netThrough(addDaysIso(yearStart, -1)),
    ]);
    const net = new Map<number, bigint>();
    for (const id of new Set([...through.keys(), ...before.keys()])) {
      net.set(id, (through.get(id) ?? 0n) - (before.get(id) ?? 0n));
    }
    extra.push(
      ...closingRows(
        net,
        accountsById,
        retainedEarnings,
        groupKey(start, ctx.groupBy),
      ),
    );
  }
  return rows.concat(extra);
}
