import {
  fiscalYearContaining,
  previousFiscalYear,
} from '@/modules/ob/YearEnd/FiscalYear';
import { addDays, daysInMonth, isIsoDate, parts, weekdayOf } from './schedule';

/**
 * Evenbooks M7.4e: a saved report's period resolved against the run date, so "Last month" means the month
 * before the email goes out. Presets and their ranges follow the web viewer
 * (`packages/web/src/features/reports/periods.ts`); weeks start on Sunday.
 */
export interface ResolvedPeriod {
  fromDate: string;
  toDate: string;
  preset: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** First day of month index (year*12 + month-1). */
const monthStart = (idx: number) =>
  `${String(Math.floor(idx / 12)).padStart(4, '0')}-${pad((idx % 12) + 1)}-01`;
const monthEnd = (idx: number) => {
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return `${String(y).padStart(4, '0')}-${pad(m)}-${pad(daysInMonth(y, m))}`;
};

type Range = { from: string; to: string };

/** Presets a schedule may use; 'custom' keeps the saved fixed dates. */
export const SCHEDULABLE_PERIODS = [
  'custom',
  'today',
  'yesterday',
  'this_week',
  'this_week_td',
  'last_week',
  'this_month',
  'this_month_td',
  'last_month',
  'this_quarter',
  'this_quarter_td',
  'last_quarter',
  'this_year',
  'this_year_td',
  'this_year_to_last_month',
  'last_year',
  'this_fiscal_year',
  'this_fiscal_year_td',
  'last_fiscal_year',
  'last_7_days',
  'last_30_days',
  'last_90_days',
  'last_365_days',
] as const;

export function presetRange(
  preset: string,
  today: string,
  fiscalStartMonth: number,
): Range | null {
  const [y, m] = parts(today);
  const mi = y * 12 + (m - 1);
  const qStart = y * 12 + Math.floor((m - 1) / 3) * 3;
  const weekStart = addDays(today, -weekdayOf(today));
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'this_week':
      return { from: weekStart, to: addDays(weekStart, 6) };
    case 'this_week_td':
      return { from: weekStart, to: today };
    case 'last_week':
      return { from: addDays(weekStart, -7), to: addDays(weekStart, -1) };
    case 'this_month':
      return { from: monthStart(mi), to: monthEnd(mi) };
    case 'this_month_td':
      return { from: monthStart(mi), to: today };
    case 'last_month':
      return { from: monthStart(mi - 1), to: monthEnd(mi - 1) };
    case 'this_quarter':
      return { from: monthStart(qStart), to: monthEnd(qStart + 2) };
    case 'this_quarter_td':
      return { from: monthStart(qStart), to: today };
    case 'last_quarter':
      return { from: monthStart(qStart - 3), to: monthEnd(qStart - 1) };
    case 'this_year':
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'this_year_td':
      return { from: `${y}-01-01`, to: today };
    case 'this_year_to_last_month':
      return { from: `${y}-01-01`, to: monthEnd(mi - 1) };
    case 'last_year':
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case 'this_fiscal_year':
      return fiscalYearContaining(today, fiscalStartMonth);
    case 'this_fiscal_year_td':
      return {
        from: fiscalYearContaining(today, fiscalStartMonth).from,
        to: today,
      };
    case 'last_fiscal_year':
      return previousFiscalYear(today, fiscalStartMonth);
    case 'last_7_days':
      return { from: addDays(today, -6), to: today };
    case 'last_30_days':
      return { from: addDays(today, -29), to: today };
    case 'last_90_days':
      return { from: addDays(today, -89), to: today };
    case 'last_365_days':
      return { from: addDays(today, -364), to: today };
    default:
      return null;
  }
}

export interface PeriodOptions {
  period?: unknown;
  from?: unknown;
  to?: unknown;
}

/** The preset a saved report uses (its own, else custom dates, else the viewer default). */
export function presetOf(options: PeriodOptions, asOf: boolean): string {
  if (typeof options.period === 'string') return options.period;
  if (options.from || options.to) return 'custom';
  return asOf ? 'today' : 'this_year_td';
}

/** True when the saved options can be resolved on a run date. */
export function periodSupported(options: PeriodOptions, asOf: boolean) {
  const preset = presetOf(options, asOf);
  if (preset === 'custom') {
    return asOf
      ? isIsoDate(options.to)
      : isIsoDate(options.from) && isIsoDate(options.to);
  }
  return (SCHEDULABLE_PERIODS as readonly string[]).includes(preset);
}

/**
 * Report dates on `runDate`. As-of reports (balance sheet, aging) use only the end date, as the viewer does.
 * Returns null when the preset is not supported.
 */
export function resolvePeriod(
  options: PeriodOptions,
  runDate: string,
  fiscalStartMonth: number,
  asOf: boolean,
): ResolvedPeriod | null {
  if (!periodSupported(options, asOf)) return null;
  const preset = presetOf(options, asOf);
  const range =
    preset === 'custom'
      ? {
          from: isIsoDate(options.from) ? options.from : (options.to as string),
          to: options.to as string,
        }
      : presetRange(preset, runDate, fiscalStartMonth);
  if (!range) return null;
  if (asOf) return { fromDate: range.to, toDate: range.to, preset };
  return { fromDate: range.from, toDate: range.to, preset };
}
