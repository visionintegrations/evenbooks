import {
  EndType,
  LIMITS,
  Repeat,
  scheduleError,
} from './ReportSchedules.types';
import { Recurrence, toIso, validateRecurrence } from './schedule';
import { checkRecipients, RecipientPolicy } from './recipients';

/** Evenbooks M7.4e: create/edit input (camelCase after the global request transform). */
export interface ScheduleInput {
  savedReportId?: number;
  repeat?: Repeat;
  everyN?: number | null;
  weekday?: number | null;
  dayOfMonth?: number | null;
  secondDay?: number | null;
  startDate?: string;
  endType?: EndType;
  endDate?: string | null;
  endAfter?: number | null;
  to?: string[];
  cc?: string[] | null;
  subject?: string;
  note?: string | null;
  attachPdf?: boolean;
  attachXlsx?: boolean;
  bodyTable?: boolean;
}

export interface NormalizedSchedule {
  savedReportId: number;
  recurrence: Recurrence;
  to: string[];
  cc: string[];
  subject: string;
  note: string | null;
  attachPdf: boolean;
  attachXlsx: boolean;
  bodyTable: boolean;
}

/** The stored row as an input, so an edit is validated as a whole (existing values + changes). */
export function rowToInput(row: {
  savedReportId: number;
  repeatType: Repeat;
  everyN: number;
  weekday?: number | null;
  dayOfMonth?: number | null;
  secondDay?: number | null;
  startDate: string | Date;
  endType: EndType;
  endDate?: string | Date | null;
  endAfter?: number | null;
  toRecipients: string[];
  ccRecipients?: string[] | null;
  subject: string;
  note?: string | null;
  attachPdf: boolean | number;
  attachXlsx: boolean | number;
  bodyTable: boolean | number;
}): ScheduleInput {
  return {
    savedReportId: row.savedReportId,
    repeat: row.repeatType,
    everyN: row.everyN,
    weekday: row.weekday ?? null,
    dayOfMonth: row.dayOfMonth ?? null,
    secondDay: row.secondDay ?? null,
    startDate: toIso(row.startDate) ?? undefined,
    endType: row.endType,
    endDate: toIso(row.endDate),
    endAfter: row.endAfter ?? null,
    to: row.toRecipients ?? [],
    cc: row.ccRecipients ?? [],
    subject: row.subject,
    note: row.note ?? null,
    attachPdf: !!row.attachPdf,
    attachXlsx: !!row.attachXlsx,
    bodyTable: !!row.bodyTable,
  };
}

const HEADER_UNSAFE = /[\r\n\u0000-\u001f\u007f]/;

/**
 * Validates a complete schedule. Recipients are checked against the policy (Decision 2): any address that is
 * neither an active organization user nor on an allowed domain refuses the whole save, naming the addresses.
 */
export function normalizeSchedule(
  input: ScheduleInput,
  policy: RecipientPolicy,
  defaults: { today: string; reportName: string },
): NormalizedSchedule {
  if (!Number.isInteger(input.savedReportId) || input.savedReportId! < 1) {
    throw scheduleError('SAVED_REPORT_REQUIRED');
  }
  const recurrence: Recurrence = {
    repeat: input.repeat as Repeat,
    everyN: input.everyN ?? 1,
    weekday: input.repeat === 'weekly' ? (input.weekday ?? null) : null,
    dayOfMonth:
      input.repeat === 'monthly' || input.repeat === 'semi_monthly'
        ? (input.dayOfMonth ?? null)
        : null,
    secondDay:
      input.repeat === 'semi_monthly' ? (input.secondDay ?? null) : null,
    startDate: input.startDate ?? defaults.today,
    endType: input.endType ?? 'none',
    endDate:
      (input.endType ?? 'none') === 'on_date' ? (input.endDate ?? null) : null,
    endAfter:
      (input.endType ?? 'none') === 'after_n' ? (input.endAfter ?? null) : null,
  };
  validateRecurrence(recurrence);

  const toList = Array.isArray(input.to) ? input.to : [];
  const ccList = Array.isArray(input.cc) ? input.cc : [];
  if (toList.length === 0) throw scheduleError('RECIPIENTS_REQUIRED');
  if (
    toList.length > LIMITS.RECIPIENTS_PER_LIST ||
    ccList.length > LIMITS.RECIPIENTS_PER_LIST
  ) {
    throw scheduleError('RECIPIENTS_TOO_MANY', {
      max: LIMITS.RECIPIENTS_PER_LIST,
    });
  }
  const to = checkRecipients(toList, policy);
  const cc = checkRecipients(ccList, policy);
  const rejected = [...to.rejected, ...cc.rejected];
  const invalid = rejected.filter((r) => r.reason === 'invalid');
  if (invalid.length) {
    throw scheduleError('RECIPIENT_INVALID', {
      recipients: invalid.map((r) => r.email),
    });
  }
  if (rejected.length) {
    throw scheduleError('RECIPIENT_NOT_ALLOWED', {
      recipients: rejected.map((r) => r.email),
    });
  }
  const ccOnly = cc.allowed.filter((e) => !to.allowed.includes(e));

  const subject = (input.subject ?? defaults.reportName)
    .replace(/\s+/g, ' ')
    .trim();
  if (
    !subject ||
    subject.length > LIMITS.SUBJECT_LENGTH ||
    HEADER_UNSAFE.test(subject)
  ) {
    throw scheduleError('SUBJECT_INVALID');
  }
  const note = input.note == null ? null : String(input.note);
  if (note && note.length > LIMITS.NOTE_LENGTH)
    throw scheduleError('NOTE_TOO_LONG');

  const attachPdf = input.attachPdf ?? true;
  const attachXlsx = input.attachXlsx ?? false;
  const bodyTable = input.bodyTable ?? false;
  if (!attachPdf && !attachXlsx && !bodyTable)
    throw scheduleError('FORMAT_REQUIRED');

  return {
    savedReportId: input.savedReportId!,
    recurrence,
    to: to.allowed,
    cc: ccOnly,
    subject,
    note: note || null,
    attachPdf: !!attachPdf,
    attachXlsx: !!attachXlsx,
    bodyTable: !!bodyTable,
  };
}
