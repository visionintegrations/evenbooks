import {
  END_TYPES,
  EndType,
  LIMITS,
  Repeat,
  REPEATS,
  scheduleError,
} from './ReportSchedules.types';

/**
 * Evenbooks M7.4e: pure next-date maths for report schedules. Dates are ISO `YYYY-MM-DD` strings and all
 * arithmetic is integer UTC, so neither the host time zone nor DST can move a date. Every occurrence is
 * anchored to the start date (monthly "every 2 months" counts from the start month).
 */
export interface Recurrence {
  repeat: Repeat;
  everyN?: number | null;
  /** Weekly: 0 = Sunday ... 6 = Saturday (default: the start date's weekday). */
  weekday?: number | null;
  /** Monthly / semi-monthly: 1-31; a day past the month's end means its last day. */
  dayOfMonth?: number | null;
  /** Semi-monthly: the second day of the month, after `dayOfMonth`. */
  secondDay?: number | null;
  startDate: string;
  endType?: EndType | null;
  endDate?: string | null;
  endAfter?: number | null;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const fmt = (y: number, m: number, d: number) =>
  `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = ISO.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function parts(iso: string): [number, number, number] {
  const m = ISO.exec(String(iso).slice(0, 10));
  if (!m) throw new Error(`Invalid date: ${iso}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** YYYY-MM-DD from a Date (UTC parts, as MySQL DATE columns come back) or a string. */
export function toIso(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    return fmt(
      value.getUTCFullYear(),
      value.getUTCMonth() + 1,
      value.getUTCDate(),
    );
  }
  const s = String(value).slice(0, 10);
  return isIsoDate(s) ? s : null;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = parts(iso);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

const dayNumber = (iso: string) => {
  const [y, m, d] = parts(iso);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
};

export const daysBetween = (from: string, to: string) =>
  dayNumber(to) - dayNumber(from);

export const weekdayOf = (iso: string) => {
  const [y, m, d] = parts(iso);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/** The date in month index `monthIndex` (year*12 + month-1) on `day`, clamped to the month's end. */
const onDay = (monthIndex: number, day: number) => {
  const y = Math.floor(monthIndex / 12);
  const m = (monthIndex % 12) + 1;
  return fmt(y, m, Math.min(day, daysInMonth(y, m)));
};

const monthIndexOf = (iso: string) => {
  const [y, m] = parts(iso);
  return y * 12 + (m - 1);
};

const intIn = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** Throws a 400 ServiceError when the recurrence is not usable. */
export function validateRecurrence(r: Recurrence): void {
  if (!REPEATS.includes(r.repeat)) throw scheduleError('REPEAT_INVALID');
  if (!isIsoDate(r.startDate)) throw scheduleError('START_DATE_INVALID');
  if (r.everyN != null && !intIn(r.everyN, 1, LIMITS.EVERY_N_MAX)) {
    throw scheduleError('REPEAT_INVALID', { field: 'every_n' });
  }
  if (r.repeat === 'weekly' && r.weekday != null && !intIn(r.weekday, 0, 6)) {
    throw scheduleError('REPEAT_INVALID', { field: 'weekday' });
  }
  if (
    (r.repeat === 'monthly' || r.repeat === 'semi_monthly') &&
    r.dayOfMonth != null &&
    !intIn(r.dayOfMonth, 1, 31)
  ) {
    throw scheduleError('REPEAT_INVALID', { field: 'day_of_month' });
  }
  if (r.repeat === 'semi_monthly') {
    const first = r.dayOfMonth ?? 1;
    if (!intIn(r.secondDay, 1, 31) || (r.secondDay as number) <= first) {
      throw scheduleError('REPEAT_INVALID', { field: 'second_day' });
    }
  }
  const endType = r.endType ?? 'none';
  if (!END_TYPES.includes(endType)) throw scheduleError('END_INVALID');
  if (endType === 'on_date') {
    if (!isIsoDate(r.endDate) || r.endDate < r.startDate) {
      throw scheduleError('END_INVALID', { field: 'end_date' });
    }
  }
  if (endType === 'after_n' && !intIn(r.endAfter, 1, LIMITS.END_AFTER_MAX)) {
    throw scheduleError('END_INVALID', { field: 'end_after' });
  }
}

/** The first scheduled date on or after max(start, from). */
export function firstRunOnOrAfter(r: Recurrence, from: string): string {
  const start = r.startDate;
  const target = from > start ? from : start;
  const n = Math.max(1, Number(r.everyN) || 1);
  switch (r.repeat) {
    case 'daily': {
      const k = Math.ceil(Math.max(0, daysBetween(start, target)) / n);
      return addDays(start, k * n);
    }
    case 'weekly': {
      const wd = r.weekday ?? weekdayOf(start);
      const anchor = addDays(start, (wd - weekdayOf(start) + 7) % 7);
      if (anchor >= target) return anchor;
      const step = 7 * n;
      const k = Math.ceil(daysBetween(anchor, target) / step);
      return addDays(anchor, k * step);
    }
    case 'monthly': {
      const day = r.dayOfMonth ?? parts(start)[2];
      const base = monthIndexOf(start);
      let k = Math.max(0, Math.floor((monthIndexOf(target) - base) / n) - 1);
      for (;;) {
        const candidate = onDay(base + k * n, day);
        if (candidate >= target) return candidate;
        k += 1;
      }
    }
    case 'semi_monthly': {
      const days = [r.dayOfMonth ?? 1, r.secondDay as number];
      let month = monthIndexOf(target) - 1;
      for (;;) {
        for (const day of days) {
          const candidate = onDay(month, day);
          if (candidate >= target) return candidate;
        }
        month += 1;
      }
    }
    default:
      throw scheduleError('REPEAT_INVALID');
  }
}

/** The first scheduled date strictly after `after`. */
export const nextRunAfter = (r: Recurrence, after: string): string =>
  firstRunOnOrAfter(r, addDays(after, 1));

/** True when `date` falls after the schedule's end date. */
export const pastEndDate = (r: Recurrence, date: string): boolean =>
  (r.endType ?? 'none') === 'on_date' && !!r.endDate && date > r.endDate;

/** A short label for lists: "Every 2 weeks", "Twice a month". */
export function repeatLabel(r: Pick<Recurrence, 'repeat' | 'everyN'>): string {
  const n = Math.max(1, Number(r.everyN) || 1);
  if (r.repeat === 'semi_monthly') return 'Twice a month';
  const unit = { daily: 'day', weekly: 'week', monthly: 'month' }[r.repeat];
  if (!unit) return '';
  return n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
}
