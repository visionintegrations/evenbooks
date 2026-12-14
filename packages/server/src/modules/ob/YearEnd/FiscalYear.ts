/**
 * Evenbooks (B4): fiscal-year arithmetic on ISO `YYYY-MM-DD` strings.
 * Pure integer date maths in UTC, so the server time zone can never move a boundary.
 * Mirrored in packages/web/src/lib/fiscal-year.ts.
 */

export const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const;

export interface DateRange {
  from: string;
  to: string;
}

/** 1-12 from the engine's `fiscal_year` metadata (a month name); unknown or empty means January. */
export function monthFromName(name: string | null | undefined): number {
  const i = MONTH_NAMES.indexOf(
    String(name ?? '')
      .trim()
      .toLowerCase() as never,
  );
  return i < 0 ? 1 : i + 1;
}

export function monthName(month: number): string {
  return MONTH_NAMES[month - 1];
}

export function isValidMonth(month: unknown): month is number {
  return (
    Number.isInteger(month) && (month as number) >= 1 && (month as number) <= 12
  );
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function parts(iso: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) throw new Error(`Invalid date: ${iso}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(y: number, m: number, d: number): string {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = parts(iso);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** The fiscal year (first and last day) that contains `iso`. */
export function fiscalYearContaining(
  iso: string,
  startMonth: number,
): DateRange {
  const [y, m] = parts(iso);
  const startYear = m >= startMonth ? y : y - 1;
  return fiscalYearStartingIn(startYear, startMonth);
}

function fiscalYearStartingIn(
  startYear: number,
  startMonth: number,
): DateRange {
  // Last day of the month before the start month, one year on (or the same year for January).
  const endMonth = startMonth === 1 ? 12 : startMonth - 1;
  const endYear = startMonth === 1 ? startYear : startYear + 1;
  return {
    from: fmt(startYear, startMonth, 1),
    to: fmt(endYear, endMonth, daysInMonth(endYear, endMonth)),
  };
}

export function previousFiscalYear(iso: string, startMonth: number): DateRange {
  const current = fiscalYearContaining(iso, startMonth);
  return fiscalYearContaining(addDaysIso(current.from, -1), startMonth);
}

/** Every fiscal-year start date `F` with from <= F <= to, ascending. */
export function fiscalYearStartsBetween(
  from: string,
  to: string,
  startMonth: number,
): string[] {
  const out: string[] = [];
  let f = fiscalYearContaining(from, startMonth).from;
  if (f < from) f = addDaysIso(fiscalYearContaining(from, startMonth).to, 1);
  while (f <= to) {
    out.push(f);
    f = addDaysIso(fiscalYearContaining(f, startMonth).to, 1);
  }
  return out;
}

/** Normalises a Date or date-like input to `YYYY-MM-DD` using its local calendar day (as the engine's moment does). */
export function toIsoDay(input: unknown): string {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input))
    return input.slice(0, 10);
  const d = input instanceof Date ? input : new Date(input as string);
  if (Number.isNaN(d.getTime()))
    throw new Error(`Invalid date: ${String(input)}`);
  return fmt(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
