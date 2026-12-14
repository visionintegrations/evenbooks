/**
 * Fiscal-year arithmetic on ISO `YYYY-MM-DD` strings, mirroring the engine
 * (packages/server/src/modules/ob/YearEnd/FiscalYear.ts). Pure integer maths in UTC, so the browser time zone can
 * never move a boundary.
 */

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export interface DateRange {
  from: string;
  to: string;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const fmt = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

function parts(iso: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) throw new Error(`Invalid date: ${iso}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function clampMonth(month: number): number {
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : 1;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDaysUtc(iso: string, days: number): string {
  const [y, m, d] = parts(iso);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** The fiscal year (first and last day) that contains `iso`, for a start month 1-12. */
export function fiscalYearContaining(iso: string, startMonth: number): DateRange {
  const sm = clampMonth(startMonth);
  const [y, m] = parts(iso);
  const startYear = m >= sm ? y : y - 1;
  const endMonth = sm === 1 ? 12 : sm - 1;
  const endYear = sm === 1 ? startYear : startYear + 1;
  return { from: fmt(startYear, sm, 1), to: fmt(endYear, endMonth, daysInMonth(endYear, endMonth)) };
}

export function previousFiscalYear(iso: string, startMonth: number): DateRange {
  return fiscalYearContaining(addDaysUtc(fiscalYearContaining(iso, startMonth).from, -1), startMonth);
}

/** Report-period presets driven by the fiscal year, in the order the period list shows them. */
export function fiscalPresets(
  today: string,
  startMonth: number,
): { value: string; label: string; from: string; to: string }[] {
  const current = fiscalYearContaining(today, startMonth);
  const last = previousFiscalYear(today, startMonth);
  return [
    { value: 'this_fiscal_year', label: 'This fiscal year', ...current },
    { value: 'this_fiscal_year_td', label: 'This fiscal year-to-date', from: current.from, to: today },
    { value: 'last_fiscal_year', label: 'Last fiscal year', ...last },
  ];
}
