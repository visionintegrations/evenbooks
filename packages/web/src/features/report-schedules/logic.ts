/**
 * Pure rules for report email schedules (M7.4e): next send dates (the engine's `schedule.ts`, ported), the
 * recipient policy (Decision 2: company users plus an admin-managed domain allow-list), the form draft and
 * what each role may do. The engine checks all of this again; the form only explains it sooner.
 */
import { ApiError } from '@/lib/api/errors';
import type { Can } from '@/lib/permissions';
import { PERIOD_PRESETS } from '@/features/reports/periods';
import type {
  EmailStatus,
  EndType,
  OrgUser,
  Recurrence,
  Repeat,
  ReportSchedule,
  RunStatus,
  ScheduleInput,
} from './types';

export const LIMITS = {
  RECIPIENTS_PER_LIST: 25,
  SUBJECT_LENGTH: 200,
  NOTE_LENGTH: 2000,
  EVERY_N_MAX: 99,
  END_AFTER_MAX: 999,
  ALLOWED_DOMAINS: 50,
} as const;

/** The Report ability the engine checks on every `/api/ob/report-schedules` call. */
export const SCHEDULE_REPORTS = 'schedule-reports';

export const REPEAT_OPTIONS: { value: Repeat; label: string; unit: string }[] = [
  { value: 'daily', label: 'Daily', unit: 'day(s)' },
  { value: 'weekly', label: 'Weekly', unit: 'week(s)' },
  { value: 'semi_monthly', label: 'Twice a month', unit: '' },
  { value: 'monthly', label: 'Monthly', unit: 'month(s)' },
];

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Day-of-month choices: 1st ... 30th, then "Last day" (31, which the engine clamps to the month's end). */
export const DAY_OPTIONS: { value: number; label: string }[] = [
  ...Array.from({ length: 30 }, (_, i) => ({ value: i + 1, label: ordinal(i + 1) })),
  { value: 31, label: 'Last day' },
];

export function ordinal(n: number): string {
  const rem100 = n % 100;
  const suffix =
    rem100 >= 11 && rem100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10];
  return `${n}${suffix ?? 'th'}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Report period
// ---------------------------------------------------------------------------------------------------------------

/** Report types that show a single "as of" date (the engine uses the period's end date). */
export const AS_OF_TYPES = new Set(['balance-sheet', 'ar-aging-summary', 'ap-aging-summary']);

/** Presets a schedule can resolve on each send date (no open-ended or future ranges). Mirrors `period.ts`. */
export const SCHEDULABLE_PERIODS = [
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

export const PERIOD_OPTIONS = SCHEDULABLE_PERIODS.map((value) => ({
  value,
  label: PERIOD_PRESETS.find((p) => p.value === value)?.label ?? value,
}));

/** The preset a saved report's options use: its own, else "custom" for fixed dates, else the viewer default. */
export function presetOf(options: Record<string, unknown>, reportType: string): string {
  if (typeof options.period === 'string') return options.period;
  if (options.from || options.to) return 'custom';
  return AS_OF_TYPES.has(reportType) ? 'today' : 'this_year_td';
}

/** True when the engine can work out the saved report's dates on a send date. */
export function periodSupported(options: Record<string, unknown>, reportType: string): boolean {
  const preset = presetOf(options, reportType);
  if (preset === 'custom') {
    const iso = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    return AS_OF_TYPES.has(reportType) ? iso(options.to) : iso(options.from) && iso(options.to);
  }
  return (SCHEDULABLE_PERIODS as readonly string[]).includes(preset);
}

export function periodText(options: Record<string, unknown>, reportType: string): string {
  const preset = presetOf(options, reportType);
  if (preset === 'custom') {
    const from = typeof options.from === 'string' ? options.from : '';
    const to = typeof options.to === 'string' ? options.to : '';
    return AS_OF_TYPES.has(reportType) ? `As of ${to}` : `${from} to ${to} (fixed dates)`;
  }
  return PERIOD_PRESETS.find((p) => p.value === preset)?.label ?? preset;
}

// ---------------------------------------------------------------------------------------------------------------
// Next send dates (integer UTC date maths, so neither time zones nor DST move a date)
// ---------------------------------------------------------------------------------------------------------------

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const fmt = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
const parts = (iso: string): [number, number, number] => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return [y!, m!, d!];
};
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = parts(v);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = parts(iso);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

const dayNumber = (iso: string) => {
  const [y, m, d] = parts(iso);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
};
const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a);
export const weekdayOf = (iso: string) => {
  const [y, m, d] = parts(iso);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
const onDay = (monthIndex: number, day: number) => {
  const y = Math.floor(monthIndex / 12);
  const m = (monthIndex % 12) + 1;
  return fmt(y, m, Math.min(day, daysInMonth(y, m)));
};
const monthIndexOf = (iso: string) => {
  const [y, m] = parts(iso);
  return y * 12 + (m - 1);
};

/** The first send date on or after max(start date, from). */
export function firstRunOnOrAfter(r: Recurrence, from: string): string {
  const start = r.startDate;
  const target = from > start ? from : start;
  const n = Math.max(1, Number(r.everyN) || 1);
  switch (r.repeat) {
    case 'daily': {
      const k = Math.ceil(Math.max(0, daysBetween(start, target)) / n);
      return addDaysIso(start, k * n);
    }
    case 'weekly': {
      const wd = r.weekday ?? weekdayOf(start);
      const anchor = addDaysIso(start, (wd - weekdayOf(start) + 7) % 7);
      if (anchor >= target) return anchor;
      const step = 7 * n;
      return addDaysIso(anchor, Math.ceil(daysBetween(anchor, target) / step) * step);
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
      const days = [r.dayOfMonth ?? 1, r.secondDay ?? 15];
      let month = monthIndexOf(target) - 1;
      for (;;) {
        for (const day of days) {
          const candidate = onDay(month, day);
          if (candidate >= target) return candidate;
        }
        month += 1;
      }
    }
  }
}

/** Up to `count` upcoming send dates from `today`, stopping at the end date or after n sends. */
export function upcomingDates(r: Recurrence, today: string, count = 3): string[] {
  const out: string[] = [];
  const limit = r.endType === 'after_n' && r.endAfter ? Math.min(count, r.endAfter) : count;
  let next = firstRunOnOrAfter(r, today);
  while (out.length < limit) {
    if (r.endType === 'on_date' && r.endDate && next > r.endDate) break;
    out.push(next);
    next = firstRunOnOrAfter(r, addDaysIso(next, 1));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------------------------------------------

const EMAIL =
  /^(?=[^@]{1,64}@)[a-z0-9#$&'*+=?^_`{|}~-]+(?:\.[a-z0-9#$&'*+=?^_`{|}~-]+)*@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function normalizeEmail(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  return s && s.length <= 254 && EMAIL.test(s) ? s : null;
}

export function normalizeDomain(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/^@/, '');
  return s && s.length <= 253 && DOMAIN.test(s) ? s : null;
}

export type RecipientCheck = { ok: true; email: string } | { ok: false; error: string };

/** One address against the policy: a company user, or a domain on the allow-list (exact, no subdomains). */
export function checkRecipient(raw: string, users: OrgUser[], allowedDomains: string[]): RecipientCheck {
  const email = normalizeEmail(raw);
  if (!email) return { ok: false, error: `“${raw.trim()}” is not an email address.` };
  if (users.some((u) => u.email.toLowerCase() === email)) return { ok: true, email };
  const domain = email.slice(email.lastIndexOf('@') + 1);
  if (allowedDomains.includes(domain)) return { ok: true, email };
  return {
    ok: false,
    error: `${email} can’t receive scheduled reports: it isn’t a user of this company and ${domain} isn’t an allowed domain. An admin can allow the domain under Recipient domains.`,
  };
}

/** Splits pasted text ("a@x.com, b@y.com; c@z.com") into addresses. */
export const splitAddresses = (text: string): string[] =>
  text
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Adds typed text (one or more addresses) to a recipient list, checking each; the first refusal wins. */
export function addRecipients(
  text: string,
  values: string[],
  users: OrgUser[],
  allowedDomains: string[],
): { ok: true; values: string[] } | { ok: false; error: string } {
  const next = [...values];
  for (const raw of splitAddresses(text)) {
    const res = checkRecipient(raw, users, allowedDomains);
    if (!res.ok) return res;
    if (!next.includes(res.email)) next.push(res.email);
  }
  if (next.length > LIMITS.RECIPIENTS_PER_LIST)
    return { ok: false, error: `Add at most ${LIMITS.RECIPIENTS_PER_LIST} addresses.` };
  return { ok: true, values: next };
}

// ---------------------------------------------------------------------------------------------------------------
// Form draft
// ---------------------------------------------------------------------------------------------------------------

export interface ScheduleDraft {
  savedReportId: string;
  repeat: Repeat;
  everyN: string;
  weekday: number;
  dayOfMonth: number;
  secondDay: number;
  startDate: string;
  endType: EndType;
  endDate: string;
  endAfter: string;
  to: string[];
  cc: string[];
  subject: string;
  note: string;
  attachPdf: boolean;
  attachXlsx: boolean;
  bodyTable: boolean;
}

export type DraftErrors = Partial<Record<keyof ScheduleDraft | 'format', string>>;

export const defaultSubject = (reportName: string) => `${reportName} (scheduled report)`.slice(0, 200);

export function emptyDraft(today: string, savedReportId = '', reportName = ''): ScheduleDraft {
  return {
    savedReportId,
    repeat: 'monthly',
    everyN: '1',
    weekday: weekdayOf(today),
    dayOfMonth: 1,
    secondDay: 15,
    startDate: today,
    endType: 'none',
    endDate: '',
    endAfter: '12',
    to: [],
    cc: [],
    subject: reportName ? defaultSubject(reportName) : '',
    note: '',
    attachPdf: true,
    attachXlsx: false,
    bodyTable: false,
  };
}

export function draftFromSchedule(s: ReportSchedule): ScheduleDraft {
  return {
    savedReportId: s.savedReportId,
    repeat: s.repeat,
    everyN: String(s.everyN || 1),
    weekday: s.weekday ?? weekdayOf(s.startDate),
    dayOfMonth: s.dayOfMonth ?? 1,
    secondDay: s.secondDay ?? 15,
    startDate: s.startDate,
    endType: s.endType,
    endDate: s.endDate ?? '',
    endAfter: String(s.endAfter ?? s.remainingRuns ?? 12),
    to: [...s.to],
    cc: [...s.cc],
    subject: s.subject,
    note: s.note ?? '',
    attachPdf: s.attachPdf,
    attachXlsx: s.attachXlsx,
    bodyTable: s.bodyTable,
  };
}

/** The recurrence a draft describes (used for the "Next sends" preview and the payload). */
export function draftRecurrence(d: ScheduleDraft): Recurrence {
  return {
    repeat: d.repeat,
    everyN: d.repeat === 'semi_monthly' ? 1 : Math.max(1, Math.trunc(Number(d.everyN)) || 1),
    weekday: d.repeat === 'weekly' ? d.weekday : null,
    dayOfMonth: d.repeat === 'monthly' || d.repeat === 'semi_monthly' ? d.dayOfMonth : null,
    secondDay: d.repeat === 'semi_monthly' ? d.secondDay : null,
    startDate: d.startDate,
    endType: d.endType,
    endDate: d.endType === 'on_date' ? d.endDate : null,
    endAfter: d.endType === 'after_n' ? Math.trunc(Number(d.endAfter)) : null,
  };
}

const intIn = (raw: string, min: number, max: number) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max;
};

/** Checks the draft and builds the engine body, or returns per-field messages. */
export function draftToInput(
  d: ScheduleDraft,
  ctx: { today: string; users: OrgUser[]; allowedDomains: string[]; isNew?: boolean },
): { input: ScheduleInput } | { errors: DraftErrors } {
  const errors: DraftErrors = {};
  if (!d.savedReportId) errors.savedReportId = 'Choose a report.';
  if (d.repeat !== 'semi_monthly' && !intIn(d.everyN, 1, LIMITS.EVERY_N_MAX))
    errors.everyN = `Enter a whole number from 1 to ${LIMITS.EVERY_N_MAX}.`;
  if (d.repeat === 'semi_monthly' && d.secondDay <= d.dayOfMonth)
    errors.secondDay = 'The second day must come after the first.';
  if (!isIsoDate(d.startDate)) errors.startDate = 'Enter a start date.';
  else if (ctx.isNew && d.startDate < ctx.today) errors.startDate = 'The start date can’t be in the past.';
  if (d.endType === 'on_date') {
    if (!isIsoDate(d.endDate)) errors.endDate = 'Enter an end date.';
    else if (isIsoDate(d.startDate) && d.endDate < d.startDate)
      errors.endDate = 'The end date is before the start date.';
  }
  if (d.endType === 'after_n' && !intIn(d.endAfter, 1, LIMITS.END_AFTER_MAX))
    errors.endAfter = `Enter a whole number from 1 to ${LIMITS.END_AFTER_MAX}.`;

  const checkList = (list: string[], field: 'to' | 'cc') => {
    if (list.length > LIMITS.RECIPIENTS_PER_LIST) {
      errors[field] = `Add at most ${LIMITS.RECIPIENTS_PER_LIST} addresses.`;
      return;
    }
    for (const email of list) {
      const res = checkRecipient(email, ctx.users, ctx.allowedDomains);
      if (!res.ok) {
        errors[field] = res.error;
        return;
      }
    }
  };
  if (!d.to.length) errors.to = 'Add at least one recipient.';
  else checkList(d.to, 'to');
  checkList(d.cc, 'cc');

  const subject = d.subject.replace(/\s+/g, ' ').trim();
  if (!subject) errors.subject = 'Enter a subject.';
  else if (subject.length > LIMITS.SUBJECT_LENGTH)
    errors.subject = `Keep the subject under ${LIMITS.SUBJECT_LENGTH} characters.`;
  if (d.note.length > LIMITS.NOTE_LENGTH)
    errors.note = `Keep the note under ${LIMITS.NOTE_LENGTH} characters.`;
  if (!d.attachPdf && !d.attachXlsx && !d.bodyTable)
    errors.format = 'Choose at least one way to send the report.';

  if (Object.keys(errors).length) return { errors };
  if (isIsoDate(d.startDate) && upcomingDates(draftRecurrence(d), ctx.today, 1).length === 0)
    return { errors: { endDate: 'This schedule would never send. Move the end date later.' } };
  return {
    input: {
      ...draftRecurrence(d),
      savedReportId: d.savedReportId,
      to: d.to.map((e) => e.toLowerCase()),
      cc: d.cc.map((e) => e.toLowerCase()),
      subject,
      note: d.note.trim(),
      attachPdf: d.attachPdf,
      attachXlsx: d.attachXlsx,
      bodyTable: d.bodyTable,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Roles, labels and engine errors
// ---------------------------------------------------------------------------------------------------------------

export interface ScheduleAbilities {
  /** May open and use schedules at all. */
  use: boolean;
  /** Admin ("manage all"): edits anyone's schedule and the domain allow-list. */
  admin: boolean;
}

export function scheduleAbilities(can: Can): ScheduleAbilities {
  return { use: can('Report', SCHEDULE_REPORTS), admin: can('all', 'manage') };
}

/** Edit, pause, resume, end and "send to recipients" need the owner or an admin (the engine enforces it). */
export const canManageSchedule = (s: ReportSchedule, abilities: ScheduleAbilities, userId?: number) =>
  abilities.admin || (userId !== undefined && s.runAsUserId === userId);

export const EMAIL_STATUS: Record<EmailStatus, { label: string; tone: 'positive' | 'neutral' | 'danger' }> = {
  on: { label: 'On', tone: 'positive' },
  paused: { label: 'Paused', tone: 'neutral' },
  failed: { label: 'Needs attention', tone: 'danger' },
  ended: { label: 'Ended', tone: 'neutral' },
};

export const RUN_STATUS: Record<
  RunStatus,
  { label: string; tone: 'positive' | 'neutral' | 'danger' | 'info' }
> = {
  sending: { label: 'Sending', tone: 'info' },
  sent: { label: 'Sent', tone: 'positive' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};

const RUN_ERRORS: Record<string, string> = {
  MAIL_NOT_CONFIGURED: 'Outgoing email isn’t set up on this server.',
  MAIL_SEND_FAILED: 'The mail server refused the message.',
  RECIPIENTS_NOT_ALLOWED: 'No recipient was allowed when it was time to send.',
  OWNER_NOT_ACTIVE: 'The schedule’s owner is no longer active. Edit and save it to take it over.',
  OWNER_NOT_AUTHORISED:
    'The schedule’s owner can no longer run this report. Edit and save it to take it over.',
  REPORT_NOT_FOUND: 'The custom report was deleted, so the schedule ended.',
  REPORT_TYPE_NOT_SCHEDULABLE: 'This report type can’t be emailed on a schedule.',
  REPORT_FAILED: 'The report couldn’t be built.',
  ATTACHMENT_TOO_LARGE: 'The report was too large to email (10 MB limit).',
  RUN_INTERRUPTED: 'The send stopped before it finished.',
};

export const runErrorText = (code: string | null): string =>
  code ? (RUN_ERRORS[code] ?? code.replace(/_/g, ' ').toLowerCase()) : '';

const SAVE_ERRORS: Record<string, { field?: keyof DraftErrors; message: string }> = {
  RECIPIENT_NOT_ALLOWED: {
    field: 'to',
    message: 'One or more addresses aren’t company users or on an allowed domain.',
  },
  RECIPIENT_INVALID: { field: 'to', message: 'One or more addresses aren’t valid email addresses.' },
  RECIPIENTS_REQUIRED: { field: 'to', message: 'Add at least one recipient.' },
  RECIPIENTS_TOO_MANY: { field: 'to', message: 'Too many recipients (25 per list at most).' },
  REPORT_TYPE_NOT_SCHEDULABLE: {
    field: 'savedReportId',
    message: 'This report can’t be emailed on a schedule.',
  },
  REPORT_PERIOD_UNSUPPORTED: {
    field: 'savedReportId',
    message: 'This report’s date range can’t move with each send. Pick a range like “Last month”.',
  },
  START_DATE_INVALID: { field: 'startDate', message: 'Check the start date.' },
  END_INVALID: { field: 'endDate', message: 'Check when the schedule ends.' },
  FORMAT_REQUIRED: { field: 'format', message: 'Choose at least one way to send the report.' },
  SUBJECT_INVALID: { field: 'subject', message: 'Check the subject.' },
  NOTE_TOO_LONG: { field: 'note', message: 'The note is too long.' },
  SCHEDULE_LIMIT_REACHED: { message: 'This company already has 100 schedules. End one first.' },
  SCHEDULE_ENDED: { message: 'This schedule has ended.' },
  ALLOWED_DOMAIN_INVALID: { message: 'One of the domains isn’t valid.' },
};

/** Maps an engine refusal to a message (and the form field it belongs to, when known). */
export function saveErrorOf(err: unknown): { field?: keyof DraftErrors; message: string } {
  if (err instanceof ApiError) {
    for (const code of err.codes) if (SAVE_ERRORS[code]) return SAVE_ERRORS[code]!;
    return { message: err.message };
  }
  return { message: err instanceof Error ? err.message : 'The schedule could not be saved.' };
}

export function formatBytes(n: number | null): string {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** "Every month on the 1st", "Every 2 weeks on Monday", "Twice a month on the 1st and 15th". */
export function cadenceText(r: Recurrence): string {
  const n = Math.max(1, r.everyN || 1);
  const every = (unit: string) => (n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`);
  const day = (d: number | null) => (d === 31 ? 'the last day' : `the ${ordinal(d ?? 1)}`);
  switch (r.repeat) {
    case 'daily':
      return every('day');
    case 'weekly':
      return `${every('week')} on ${WEEKDAYS[r.weekday ?? weekdayOf(r.startDate)]}`;
    case 'monthly':
      return `${every('month')} on ${day(r.dayOfMonth)}`;
    case 'semi_monthly':
      return `Twice a month on ${day(r.dayOfMonth)} and ${day(r.secondDay)}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Form route search: `?saved=<id>` (a custom report) or `?report=<key>&opts=<json>` (a standard report view)
// ---------------------------------------------------------------------------------------------------------------

export interface ScheduleSearch {
  saved?: string;
  report?: string;
  /** The report viewer's options (JSON), kept when the standard report is saved as a custom report. */
  opts?: string;
}

export function parseScheduleSearch(s: Record<string, unknown>): ScheduleSearch {
  const out: ScheduleSearch = {};
  if (typeof s.saved === 'string' && /^[\w-]{1,40}$/.test(s.saved)) out.saved = s.saved;
  else if (typeof s.saved === 'number') out.saved = String(s.saved);
  if (typeof s.report === 'string' && /^[a-z0-9-]{1,60}$/.test(s.report)) out.report = s.report;
  if (typeof s.opts === 'string' && s.opts.length <= 2000) out.opts = s.opts;
  else if (s.opts && typeof s.opts === 'object') out.opts = JSON.stringify(s.opts).slice(0, 2000);
  return out;
}

/** The viewer options carried in `opts` (drill-downs and the saved-report id are dropped). */
export function optionsFromSearch(opts: string | undefined): Record<string, unknown> {
  if (!opts) return {};
  try {
    const parsed = JSON.parse(opts) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const { drill: _drill, saved: _saved, ...rest } = parsed as Record<string, unknown>;
    return rest;
  } catch {
    return {};
  }
}

/**
 * An edit of a schedule whose saved report is private to someone else: the engine withheld its subject and
 * note, so the form never had them. Leave them out so the stored values are kept.
 */
export function editInput(
  input: ScheduleInput,
  schedule: { reportPrivate?: boolean } | null | undefined,
): ScheduleInput {
  if (!schedule?.reportPrivate) return input;
  const { subject: _subject, note: _note, ...rest } = input;
  return rest;
}
