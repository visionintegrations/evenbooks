import { centsToNumber, toCents } from './fx-money';
import {
  REVALUATION_TYPES,
  RevaluationLine,
  serializeLine,
  serializeNotRevalued,
  totalAdjustment,
} from './fx-revaluation';

/**
 * Evenbooks M8-FX slice 1b: realized and unrealized exchange gain/loss
 * reports, home currency, exact cents. Gain is positive.
 */
export interface GainLossRow {
  date: unknown;
  transactionType: string;
  transactionId: number;
  transactionNumber?: string | null;
  debit: unknown;
  credit: unknown;
}

/** Report type of a ledger reference type: manual journals are their own group. */
const REPORT_TYPES: Record<string, string> = { Journal: 'ManualJournal' };
const reportType = (type: string) => REPORT_TYPES[type] ?? type;

const isoDate = (value: unknown) =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value ?? '').slice(0, 10);

/**
 * Realized gain/loss from the Exchange Gain or Loss rows (accrual view):
 * credit - debit per transaction, then per transaction type. Revaluation
 * journals are unrealized and left out.
 */
export const realizedGainLoss = (rows: GainLossRow[]) => {
  const excluded = new Set<string>(REVALUATION_TYPES);
  const byTxn = new Map<
    string,
    {
      date: string;
      transactionType: string;
      transactionId: number;
      transactionNumber: string | null;
      cents: bigint;
    }
  >();
  for (const r of rows) {
    if (excluded.has(r.transactionType)) continue;
    const key = `${r.transactionType}:${r.transactionId}`;
    const t = byTxn.get(key) ?? {
      date: isoDate(r.date),
      transactionType: reportType(r.transactionType),
      transactionId: Number(r.transactionId),
      transactionNumber: r.transactionNumber ?? null,
      cents: 0n,
    };
    t.cents += toCents(r.credit ?? 0) - toCents(r.debit ?? 0);
    if (isoDate(r.date) < t.date) t.date = isoDate(r.date);
    byTxn.set(key, t);
  }
  const transactions = [...byTxn.values()]
    .filter((t) => t.cents !== 0n)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.transactionType.localeCompare(b.transactionType) ||
        a.transactionId - b.transactionId,
    );
  const types = new Map<string, bigint>();
  for (const t of transactions) {
    types.set(
      t.transactionType,
      (types.get(t.transactionType) ?? 0n) + t.cents,
    );
  }
  const total = transactions.reduce((s, t) => s + t.cents, 0n);
  return {
    total: centsToNumber(total),
    byType: [...types.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([transactionType, cents]) => ({
        transactionType,
        gainLoss: centsToNumber(cents),
      })),
    transactions: transactions.map(({ cents, ...t }) => ({
      ...t,
      gainLoss: centsToNumber(cents),
    })),
  };
};

/**
 * Rates on the wire: a list sorted by currency, not a `{ EUR: rate }` map. The global SerializeInterceptor
 * snake-cases every object key, so a map key `EUR` would reach the client as `e_u_r`.
 */
export const ratesList = (rates: Record<string, string>) =>
  Object.keys(rates ?? {})
    .sort()
    .map((currencyCode) => ({ currencyCode, rate: rates[currencyCode] }));

/** Unrealized gain/loss at a date: the revaluation computation, not posted. */
export const unrealizedGainLoss = (
  asOfDate: string,
  rates: Record<string, string>,
  lines: RevaluationLine[],
  posted: { id: number; gainLoss: number } | null,
  notRevalued: ReturnType<typeof serializeNotRevalued> = [],
) => ({
  asOfDate,
  rates: ratesList(rates),
  items: lines.map(serializeLine),
  notRevalued,
  total: centsToNumber(totalAdjustment(lines)),
  posted,
});
