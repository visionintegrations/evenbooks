/**
 * Report period presets (spec 6.3: the QuickBooks "Report period" list), computed from today and the company's
 * fiscal year start month (`ds().fiscalYear()`, see `useFiscalStartMonth`). Dates are ISO `YYYY-MM-DD`; weeks start
 * on Sunday. The fiscal-year presets come from `fiscalPresets` (lib/fiscal-year, B4), the same ranges the engine uses.
 */
import { addDays, fromIso, toIso } from '@/lib/dates';
import { fiscalPresets } from '@/lib/fiscal-year';

export interface PeriodPreset {
  value: string;
  label: string;
}

export const PERIOD_PRESETS: PeriodPreset[] = [
  { value: 'all', label: 'All dates' },
  { value: 'custom', label: 'Custom' },
  { value: 'today', label: 'Today' },
  { value: 'this_week', label: 'This week' },
  { value: 'this_week_td', label: 'This week-to-date' },
  { value: 'this_month', label: 'This month' },
  { value: 'this_month_td', label: 'This month-to-date' },
  { value: 'this_quarter', label: 'This quarter' },
  { value: 'this_quarter_td', label: 'This quarter-to-date' },
  { value: 'this_year', label: 'This year' },
  { value: 'this_year_td', label: 'This year-to-date' },
  { value: 'this_year_to_last_month', label: 'This year-to-last-month' },
  { value: 'this_fiscal_year', label: 'This fiscal year' },
  { value: 'this_fiscal_year_td', label: 'This fiscal year-to-date' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last_week', label: 'Last week' },
  { value: 'last_month', label: 'Last month' },
  { value: 'last_quarter', label: 'Last quarter' },
  { value: 'last_year', label: 'Last year' },
  { value: 'last_fiscal_year', label: 'Last fiscal year' },
  { value: 'last_7_days', label: 'Last 7 days' },
  { value: 'last_30_days', label: 'Last 30 days' },
  { value: 'last_90_days', label: 'Last 90 days' },
  { value: 'last_365_days', label: 'Last 365 days' },
  { value: 'since_30_days', label: 'Since 30 days ago' },
  { value: 'since_60_days', label: 'Since 60 days ago' },
  { value: 'since_90_days', label: 'Since 90 days ago' },
  { value: 'since_365_days', label: 'Since 365 days ago' },
  { value: 'next_week', label: 'Next week' },
  { value: 'next_month', label: 'Next month' },
  { value: 'next_quarter', label: 'Next quarter' },
  { value: 'next_year', label: 'Next year' },
];

const ymd = (y: number, m: number, d: number) => toIso(new Date(y, m, d));
const endOfMonth = (y: number, m: number) => ymd(y, m + 1, 0);

/**
 * `from`/`to` for a preset ('' = open-ended). `custom` and unknown presets return null. `fiscalStartMonth` (1-12) is
 * the company's first month of the fiscal year; it has no default so no caller silently assumes January.
 */
export function periodRange(
  preset: string,
  today: string,
  fiscalStartMonth: number,
): { from: string; to: string } | null {
  const t = fromIso(today);
  const y = t.getFullYear();
  const m = t.getMonth();
  const qStart = Math.floor(m / 3) * 3;
  const weekStart = addDays(today, -t.getDay());
  const fiscal = fiscalPresets(today, fiscalStartMonth).find((p) => p.value === preset);
  if (fiscal) return { from: fiscal.from, to: fiscal.to };

  switch (preset) {
    case 'all':
      return { from: '', to: '' };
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
    case 'next_week':
      return { from: addDays(weekStart, 7), to: addDays(weekStart, 13) };
    case 'this_month':
      return { from: ymd(y, m, 1), to: endOfMonth(y, m) };
    case 'this_month_td':
      return { from: ymd(y, m, 1), to: today };
    case 'last_month':
      return { from: ymd(y, m - 1, 1), to: endOfMonth(y, m - 1) };
    case 'next_month':
      return { from: ymd(y, m + 1, 1), to: endOfMonth(y, m + 1) };
    case 'this_quarter':
      return { from: ymd(y, qStart, 1), to: endOfMonth(y, qStart + 2) };
    case 'this_quarter_td':
      return { from: ymd(y, qStart, 1), to: today };
    case 'last_quarter':
      return { from: ymd(y, qStart - 3, 1), to: endOfMonth(y, qStart - 1) };
    case 'next_quarter':
      return { from: ymd(y, qStart + 3, 1), to: endOfMonth(y, qStart + 5) };
    case 'this_year':
      return { from: ymd(y, 0, 1), to: ymd(y, 11, 31) };
    case 'this_year_td':
      return { from: ymd(y, 0, 1), to: today };
    case 'this_year_to_last_month':
      return { from: ymd(y, 0, 1), to: endOfMonth(y, m - 1) };
    case 'last_year':
      return { from: ymd(y - 1, 0, 1), to: ymd(y - 1, 11, 31) };
    case 'next_year':
      return { from: ymd(y + 1, 0, 1), to: ymd(y + 1, 11, 31) };
    case 'last_7_days':
      return { from: addDays(today, -6), to: today };
    case 'last_30_days':
      return { from: addDays(today, -29), to: today };
    case 'last_90_days':
      return { from: addDays(today, -89), to: today };
    case 'last_365_days':
      return { from: addDays(today, -364), to: today };
    case 'since_30_days':
      return { from: addDays(today, -30), to: '' };
    case 'since_60_days':
      return { from: addDays(today, -60), to: '' };
    case 'since_90_days':
      return { from: addDays(today, -90), to: '' };
    case 'since_365_days':
      return { from: addDays(today, -365), to: '' };
    default:
      return null;
  }
}

/** The period of the same length just before [from, to] (QBO "Previous period"). */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const days = Math.round((fromIso(to).getTime() - fromIso(from).getTime()) / 86_400_000);
  const prevTo = addDays(from, -1);
  return { from: addDays(prevTo, -days), to: prevTo };
}
