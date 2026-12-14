/**
 * The "Make recurring" schedule header (spec 9.3): form values, validation and the labels the Recurring
 * transactions list shows. Date maths mirrors the engine (`utils/recurrence.ts`): monthly and yearly
 * occurrences stay anchored to the start day (31st → 28th/30th → back to 31st).
 */
import type {
  RecurringFrequency,
  RecurringScheduleInput,
  RecurringScheduleType,
  RecurringTemplate,
} from '@/data/types';
import { addDays, fromIso, todayIso, toIso } from '@/lib/dates';

export type EndKind = 'none' | 'date' | 'count';

export interface ScheduleFormValues {
  name: string;
  scheduleType: RecurringScheduleType;
  frequency: RecurringFrequency;
  repeatInterval: string;
  startDate: string;
  endKind: EndKind;
  endDate: string;
  maxOccurrences: string;
  daysInAdvance: string;
  remindDaysBefore: string;
}

export const SCHEDULE_TYPES: { value: RecurringScheduleType; label: string }[] = [
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'reminder', label: 'Reminder' },
  { value: 'unscheduled', label: 'Unscheduled' },
];

export const FREQUENCIES: { value: RecurringFrequency; label: string; unit: string }[] = [
  { value: 'day', label: 'Daily', unit: 'day' },
  { value: 'week', label: 'Weekly', unit: 'week' },
  { value: 'month', label: 'Monthly', unit: 'month' },
  { value: 'year', label: 'Yearly', unit: 'year' },
];

export function blankSchedule(name = '', now = new Date()): ScheduleFormValues {
  return {
    name,
    scheduleType: 'scheduled',
    frequency: 'month',
    repeatInterval: '1',
    startDate: todayIso(now),
    endKind: 'none',
    endDate: '',
    maxOccurrences: '',
    daysInAdvance: '0',
    remindDaysBefore: '5',
  };
}

export function scheduleFromTemplate(t: RecurringTemplate): ScheduleFormValues {
  return {
    name: t.name,
    scheduleType: t.scheduleType,
    frequency: t.frequency,
    repeatInterval: String(t.repeatInterval || 1),
    startDate: t.startDate || todayIso(),
    endKind: t.endDate ? 'date' : t.maxOccurrences ? 'count' : 'none',
    endDate: t.endDate ?? '',
    maxOccurrences: t.maxOccurrences ? String(t.maxOccurrences) : '',
    daysInAdvance: String(t.daysInAdvance ?? 0),
    remindDaysBefore: String(t.remindDaysBefore ?? 0),
  };
}

const wholeNumber = (s: string, min: number) => /^\d+$/.test(s.trim()) && Number(s) >= min;

/** Field errors keyed by field name; empty when the schedule can be saved. */
export function validateSchedule(v: ScheduleFormValues): Record<string, string> {
  const e: Record<string, string> = {};
  if (!v.name.trim()) e.name = 'Enter a template name.';
  else if (v.name.trim().length > 100) e.name = 'Use 100 characters or fewer.';
  if (v.scheduleType === 'unscheduled') return e;
  if (!wholeNumber(v.repeatInterval, 1)) e.repeatInterval = 'Enter a whole number of 1 or more.';
  if (!v.startDate) e.startDate = 'Choose a start date.';
  if (v.endKind === 'date') {
    if (!v.endDate) e.endDate = 'Choose an end date.';
    else if (v.startDate && v.endDate < v.startDate) e.endDate = 'The end date is before the start date.';
  }
  if (v.endKind === 'count' && !wholeNumber(v.maxOccurrences, 1)) {
    e.maxOccurrences = 'Enter how many times, 1 or more.';
  }
  if (v.scheduleType === 'scheduled' && !wholeNumber(v.daysInAdvance, 0)) {
    e.daysInAdvance = 'Enter 0 or more days.';
  }
  if (v.scheduleType === 'reminder' && !wholeNumber(v.remindDaysBefore, 0)) {
    e.remindDaysBefore = 'Enter 0 or more days.';
  }
  return e;
}

export function toScheduleInput(v: ScheduleFormValues): RecurringScheduleInput {
  return {
    name: v.name.trim(),
    scheduleType: v.scheduleType,
    frequency: v.frequency,
    repeatInterval: Number(v.repeatInterval) || 1,
    startDate: v.startDate,
    endDate: v.endKind === 'date' ? v.endDate : null,
    maxOccurrences: v.endKind === 'count' ? Number(v.maxOccurrences) : null,
    daysInAdvance: v.scheduleType === 'scheduled' ? Number(v.daysInAdvance) || 0 : 0,
    remindDaysBefore: v.scheduleType === 'reminder' ? Number(v.remindDaysBefore) || 0 : 0,
  };
}

const daysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();

/** One interval after `current`, anchored to the start day for months and years. */
export function nextOccurrence(
  current: string,
  start: string,
  frequency: RecurringFrequency,
  interval: number,
): string {
  const n = Math.max(1, interval || 1);
  if (frequency === 'day') return addDays(current, n);
  if (frequency === 'week') return addDays(current, 7 * n);
  const cur = fromIso(current);
  const anchor = fromIso(start);
  const year = frequency === 'year' ? cur.getFullYear() + n : cur.getFullYear();
  const month = frequency === 'year' ? anchor.getMonth() : cur.getMonth() + n;
  const first = new Date(year, month, 1);
  const day = Math.min(anchor.getDate(), daysInMonth(first.getFullYear(), first.getMonth()));
  return toIso(new Date(first.getFullYear(), first.getMonth(), day));
}

/** First occurrence on or after max(start, from); null when the end date passes first. */
export function firstOccurrence(s: RecurringScheduleInput, from: string): string | null {
  if (s.scheduleType === 'unscheduled') return null;
  let d = s.startDate;
  for (let i = 0; i < 10_000 && d < from; i++)
    d = nextOccurrence(d, s.startDate, s.frequency, s.repeatInterval);
  return s.endDate && d > s.endDate ? null : d;
}

/** "Every month", "Every 2 weeks"; blank for unscheduled (as the QBO list shows). */
export function intervalLabel(
  s: Pick<RecurringScheduleInput, 'scheduleType' | 'frequency' | 'repeatInterval'>,
) {
  if (s.scheduleType === 'unscheduled') return '';
  const unit = FREQUENCIES.find((f) => f.value === s.frequency)?.unit ?? 'month';
  return s.repeatInterval > 1 ? `Every ${s.repeatInterval} ${unit}s` : `Every ${unit}`;
}

export const scheduleTypeLabel = (t: RecurringScheduleType) =>
  SCHEDULE_TYPES.find((x) => x.value === t)?.label ?? t;

/** A template's last generation error as the list shows it: the engine's message, minus its error code. */
export function lastErrorText(error: string | null | undefined): string {
  if (!error) return '';
  const m = /^[A-Z][A-Z0-9_]+:\s*(.+)$/s.exec(error);
  return m ? m[1] : error;
}
