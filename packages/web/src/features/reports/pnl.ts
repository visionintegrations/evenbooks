import { formatMoney } from '@/lib/money';
import type { PnlAccountRow, PnlSection } from '@/mocks/fixtures/profit-and-loss';

/** Report options set by the header bar and the Customize panel (spec 6.3). */
export interface ReportOptions {
  period: string;
  from: string;
  to: string;
  method: 'accrual' | 'cash';
  columns: 'total' | 'months' | 'quarters';
  showRows: 'active' | 'all' | 'nonzero';
  thousands: boolean;
  withoutCents: boolean;
  exceptZero: boolean;
  negative: 'minus' | 'parens' | 'trailing';
  negativeRed: boolean;
  comparePrevious: boolean;
  compareDollarChange: boolean;
  comparePercentChange: boolean;
  percentOfIncome: boolean;
  showCompanyName: boolean;
  showTitle: boolean;
  showPeriod: boolean;
  showPrepared: boolean;
  showBasis: boolean;
}

export const DEFAULT_OPTIONS: ReportOptions = {
  period: 'this_month',
  from: '2026-12-01',
  to: '2026-12-31',
  method: 'accrual',
  columns: 'total',
  showRows: 'active',
  thousands: false,
  withoutCents: false,
  exceptZero: false,
  negative: 'minus',
  negativeRed: false,
  comparePrevious: false,
  compareDollarChange: true,
  comparePercentChange: true,
  percentOfIncome: false,
  showCompanyName: true,
  showTitle: true,
  showPeriod: true,
  showPrepared: true,
  showBasis: true,
};

export interface Amounts {
  current: number;
  previous: number;
}

export function rowTotal(row: PnlAccountRow): Amounts {
  const own = { current: row.current, previous: row.previous };
  if (!row.children?.length) return own;
  return row.children.reduce((acc, c) => {
    const t = rowTotal(c);
    return { current: acc.current + t.current, previous: acc.previous + t.previous };
  }, own);
}

export function sectionTotal(section: PnlSection | undefined): Amounts {
  if (!section) return { current: 0, previous: 0 };
  return section.rows.reduce(
    (acc, r) => {
      const t = rowTotal(r);
      return { current: acc.current + t.current, previous: acc.previous + t.previous };
    },
    { current: 0, previous: 0 },
  );
}

const sub = (a: Amounts, b: Amounts): Amounts => ({
  current: a.current - b.current,
  previous: a.previous - b.previous,
});
const add = (a: Amounts, b: Amounts): Amounts => ({
  current: a.current + b.current,
  previous: a.previous + b.previous,
});

export interface PnlTotals {
  income: Amounts;
  cogs: Amounts;
  grossProfit: Amounts;
  expenses: Amounts;
  netOperatingIncome: Amounts;
  otherIncome: Amounts;
  otherExpenses: Amounts;
  netOtherIncome: Amounts;
  netIncome: Amounts;
}

/** Standard P&L subtotals in report order. */
export function computePnl(sections: PnlSection[]): PnlTotals {
  const get = (id: PnlSection['id']) => sectionTotal(sections.find((s) => s.id === id));
  const income = get('income');
  const cogs = get('cogs');
  const grossProfit = sub(income, cogs);
  const expenses = get('expenses');
  const netOperatingIncome = sub(grossProfit, expenses);
  const otherIncome = get('other_income');
  const otherExpenses = get('other_expenses');
  const netOtherIncome = sub(otherIncome, otherExpenses);
  const netIncome = add(netOperatingIncome, netOtherIncome);
  return {
    income,
    cogs,
    grossProfit,
    expenses,
    netOperatingIncome,
    otherIncome,
    otherExpenses,
    netOtherIncome,
    netIncome,
  };
}

/** Format a report amount using the Customize panel's number options. */
export function formatReportAmount(
  cents: number,
  o: Pick<ReportOptions, 'thousands' | 'withoutCents' | 'exceptZero' | 'negative'>,
): string {
  if (cents === 0 && o.exceptZero) return '';
  return formatMoney(cents, {
    symbol: false,
    thousands: o.thousands,
    withoutCents: o.withoutCents,
    negative: o.negative,
  });
}

export function percentChange(a: Amounts): string {
  if (a.previous === 0) return a.current === 0 ? '0.00%' : '—';
  return `${(((a.current - a.previous) / Math.abs(a.previous)) * 100).toFixed(2)}%`;
}

export function percentOf(part: number, whole: number): string {
  if (whole === 0) return '—';
  return `${((part / whole) * 100).toFixed(2)}%`;
}

export const PERIODS: { value: string; label: string; from: string; to: string }[] = [
  { value: 'all', label: 'All dates', from: '', to: '' },
  { value: 'custom', label: 'Custom', from: '', to: '' },
  { value: 'today', label: 'Today', from: '2026-12-12', to: '2026-12-12' },
  { value: 'this_week', label: 'This week', from: '2026-12-06', to: '2026-12-12' },
  { value: 'this_month', label: 'This month', from: '2026-12-01', to: '2026-12-31' },
  { value: 'this_month_td', label: 'This month-to-date', from: '2026-12-01', to: '2026-12-12' },
  { value: 'this_quarter', label: 'This quarter', from: '2026-10-01', to: '2026-12-31' },
  { value: 'this_year', label: 'This year', from: '2026-01-01', to: '2026-12-31' },
  { value: 'this_year_td', label: 'This year-to-date', from: '2026-01-01', to: '2026-12-12' },
  { value: 'last_month', label: 'Last month', from: '2026-11-01', to: '2026-11-30' },
  { value: 'last_quarter', label: 'Last quarter', from: '2026-07-01', to: '2026-09-30' },
  { value: 'last_year', label: 'Last year', from: '2025-01-01', to: '2025-12-31' },
  { value: 'last_30', label: 'Last 30 days', from: '2026-11-12', to: '2026-12-12' },
];

/** The period list with the fiscal-year presets (B4) after their calendar counterparts. */
export function withFiscalPresets(
  periods: typeof PERIODS,
  fiscal: { value: string; label: string; from: string; to: string }[],
): typeof PERIODS {
  const out = [...periods];
  const insertAfter = (anchor: string, items: typeof PERIODS) => {
    const i = out.findIndex((p) => p.value === anchor);
    out.splice(i < 0 ? out.length : i + 1, 0, ...items);
  };
  insertAfter(
    'this_year_td',
    fiscal.filter((p) => p.value.startsWith('this_')),
  );
  insertAfter(
    'last_year',
    fiscal.filter((p) => p.value.startsWith('last_')),
  );
  return out;
}
