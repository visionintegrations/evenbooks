import * as moment from 'moment';
import {
  addOccurrence,
  getFirstOccurrenceOnOrAfter,
  RecurrenceFrequency,
  RECURRENCE_DATE_FORMAT,
} from '@/utils/recurrence';
import {
  Frequency,
  FREQUENCIES,
  RecurringError,
  recurringError,
  ScheduleType,
  SCHEDULE_TYPES,
  TemplateStatus,
} from './RecurringTransactions.types';

/**
 * Evenbooks B4: pure schedule maths for recurring templates. Occurrence dates reuse the engine's
 * `@/utils/recurrence` helpers (month/year anchored to the start date), as recurring invoices do.
 */
export interface Schedule {
  scheduleType: ScheduleType;
  frequency?: Frequency | null;
  repeatInterval?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  maxOccurrences?: number | null;
  daysInAdvance?: number | null;
  remindDaysBefore?: number | null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD. All date maths here is in UTC so results never depend on the host's time zone or DST. */
export const toDateString = (value: unknown): string | null => {
  if (value == null || value === '') return null;
  if (value instanceof Date)
    return moment.utc(value).format(RECURRENCE_DATE_FORMAT);
  const s = String(value).slice(0, 10);
  return ISO.test(s) && moment.utc(s, RECURRENCE_DATE_FORMAT, true).isValid()
    ? s
    : null;
};

export const shiftDays = (date: string, days: number): string =>
  moment
    .utc(date, RECURRENCE_DATE_FORMAT)
    .add(days, 'day')
    .format(RECURRENCE_DATE_FORMAT);

export const daysBetween = (from: string, to: string): number =>
  moment
    .utc(to, RECURRENCE_DATE_FORMAT)
    .diff(moment.utc(from, RECURRENCE_DATE_FORMAT), 'days');

const maxDate = (a: string, b: string) => (a > b ? a : b);

/** Throws a ServiceError when the schedule is not usable for its type. */
export function validateSchedule(s: Schedule): void {
  if (!SCHEDULE_TYPES.includes(s.scheduleType)) {
    throw recurringError(RecurringError.SCHEDULE_TYPE_INVALID);
  }
  if (s.scheduleType === 'unscheduled') return;
  const start = toDateString(s.startDate);
  if (
    !start ||
    !FREQUENCIES.includes(s.frequency as Frequency) ||
    !Number.isInteger(Number(s.repeatInterval)) ||
    Number(s.repeatInterval) < 1
  ) {
    throw recurringError(RecurringError.SCHEDULE_REQUIRED);
  }
  const end = toDateString(s.endDate);
  if (s.endDate && (!end || end < start)) {
    throw recurringError(RecurringError.END_DATE_INVALID);
  }
}

/** The first transaction date on or after max(start, fromDate); null when none is left. */
export function firstNextDate(
  s: Schedule,
  fromDate: string,
  occurrencesCount = 0,
): string | null {
  if (s.scheduleType === 'unscheduled') return null;
  if (s.maxOccurrences != null && occurrencesCount >= s.maxOccurrences) {
    return null;
  }
  const start = toDateString(s.startDate);
  return getFirstOccurrenceOnOrAfter(
    start,
    maxDate(start, fromDate),
    s.frequency as RecurrenceFrequency,
    Number(s.repeatInterval),
    toDateString(s.endDate),
  );
}

/** When to act on `nextDate`: create (scheduled) or remind (reminder). */
export function triggerDate(
  s: Schedule,
  nextDate: string | null,
): string | null {
  if (!nextDate) return null;
  if (s.scheduleType === 'scheduled') {
    return shiftDays(nextDate, -Math.max(0, Number(s.daysInAdvance) || 0));
  }
  if (s.scheduleType === 'reminder') {
    return shiftDays(nextDate, -Math.max(0, Number(s.remindDaysBefore) || 0));
  }
  return null;
}

export interface AdvancedSchedule {
  nextDate: string | null;
  triggerDate: string | null;
  status: TemplateStatus;
}

/** The schedule after the occurrence on `occurrenceDate`, the `newCount`-th, was generated. */
export function advance(
  s: Schedule,
  occurrenceDate: string,
  newCount: number,
): AdvancedSchedule {
  const next = addOccurrence(
    occurrenceDate,
    toDateString(s.startDate),
    s.frequency as RecurrenceFrequency,
    Number(s.repeatInterval),
  );
  const end = toDateString(s.endDate);
  const exhausted =
    (!!end && next > end) ||
    (s.maxOccurrences != null && newCount >= s.maxOccurrences);
  if (exhausted) {
    return { nextDate: null, triggerDate: null, status: 'completed' };
  }
  return {
    nextDate: next,
    triggerDate: triggerDate(s, next),
    status: 'active',
  };
}

/** Next and trigger dates for a fresh, edited or resumed template. */
export function initialState(
  s: Schedule,
  fromDate: string,
  occurrencesCount = 0,
): AdvancedSchedule {
  if (s.scheduleType === 'unscheduled') {
    return { nextDate: null, triggerDate: null, status: 'active' };
  }
  const next = firstNextDate(s, fromDate, occurrencesCount);
  if (!next) return { nextDate: null, triggerDate: null, status: 'completed' };
  return {
    nextDate: next,
    triggerDate: triggerDate(s, next),
    status: 'active',
  };
}

/** A short "Every 2 months" style label, as the QBO list shows in Interval. */
export function intervalLabel(s: Schedule): string {
  if (s.scheduleType === 'unscheduled') return '';
  const n = Number(s.repeatInterval) || 1;
  const unit = { day: 'Day', week: 'Week', month: 'Month', year: 'Year' }[
    s.frequency as Frequency
  ];
  if (!unit) return '';
  return n === 1
    ? `Every ${unit.toLowerCase()}`
    : `Every ${n} ${unit.toLowerCase()}s`;
}
