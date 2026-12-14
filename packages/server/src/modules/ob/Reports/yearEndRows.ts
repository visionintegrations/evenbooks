import { addDaysIso, fiscalYearContaining } from '../YearEnd/FiscalYear';
import { Milli, ZERO } from './money';
import { LedgerRow } from './report.types';

/**
 * Evenbooks C3 + B4: the Balance Sheet rolls each closed fiscal year's net income into Retained Earnings in memory
 * (B4, `YearEndLedger.ts`); nothing is posted. The transaction report reads the posted ledger, so a Retained
 * Earnings drill-down would miss that roll. These virtual lines put it back: one line per closed fiscal year,
 * dated the first day of the next fiscal year (the date B4 uses), so the drill-down total equals the Balance
 * Sheet cell.
 */
export const YEAR_END_REFERENCE_TYPE = 'ObYearEndClose';

/** First day of the fiscal year after the one containing `iso`. */
const nextFiscalStart = (iso: string, startMonth: number) =>
  addDaysIso(fiscalYearContaining(iso, startMonth).to, 1);

/**
 * `pnlRows`: income and expense ledger lines (same basis and Class/Location filter as the report) dated before
 * the fiscal year that contains `toDate`. Returns one Retained Earnings line per closed year with a non-zero net
 * income, ascending by date. Ids are negative so they never collide with ledger ids.
 */
export const yearEndClosingRows = (
  pnlRows: LedgerRow[],
  retainedEarningsId: number,
  startMonth: number,
  toDate: string,
): LedgerRow[] => {
  const currentStart = fiscalYearContaining(toDate, startMonth).from;
  const net = new Map<string, Milli>();
  pnlRows.forEach((r) => {
    if (r.date >= currentStart) return;
    const closeDate = nextFiscalStart(r.date, startMonth);
    net.set(closeDate, (net.get(closeDate) ?? ZERO) + r.credit - r.debit);
  });
  return [...net.entries()]
    .filter(([, n]) => n !== ZERO)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([closeDate, n], i) => ({
      id: -(i + 1),
      date: closeDate,
      accountId: retainedEarningsId,
      referenceType: YEAR_END_REFERENCE_TYPE,
      referenceId: 0,
      note: `Net income of the fiscal year ended ${addDaysIso(closeDate, -1)}`,
      debit: n < ZERO ? -n : ZERO,
      credit: n > ZERO ? n : ZERO,
      contactId: null,
      contactName: null,
      contactKind: null,
    }));
};
