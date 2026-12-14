import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/**
 * Evenbooks M7.4e: scheduled report emails. See docs/evenbooks/design/m7-scheduled-reports.md.
 */
export const OB_REPORT_SCHEDULE_QUEUE = 'ob-report-schedules';
export const OB_REPORT_SCHEDULE_SCAN_JOB = 'ob-report-schedules-scan';
export const OB_REPORT_SCHEDULE_TENANT_JOB = 'ob-report-schedules-tenant';

export interface ObReportScheduleTenantJobPayload {
  organizationId: string;
}

/** Ability (on the Report subject) to create and manage report schedules. */
export const SCHEDULE_REPORTS = 'schedule-reports';

export const AUDIT_SUBJECT = 'ReportSchedule';
export const AUDIT_ACTIONS = {
  CREATED: 'report_schedule_created',
  EDITED: 'report_schedule_edited',
  PAUSED: 'report_schedule_paused',
  RESUMED: 'report_schedule_resumed',
  ENDED: 'report_schedule_ended',
  SENT: 'report_schedule_sent',
  SEND_FAILED: 'report_schedule_send_failed',
  SKIPPED: 'report_schedule_skipped',
  RECIPIENTS_REJECTED: 'report_schedule_recipients_rejected',
  ALLOWED_DOMAINS_CHANGED: 'report_schedule_allowed_domains_changed',
} as const;

export const REPEATS = ['daily', 'weekly', 'semi_monthly', 'monthly'] as const;
export type Repeat = (typeof REPEATS)[number];

export const END_TYPES = ['none', 'on_date', 'after_n'] as const;
export type EndType = (typeof END_TYPES)[number];

export const SCHEDULE_STATUSES = ['active', 'paused', 'ended'] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];

export const RUN_STATUSES = ['sending', 'sent', 'failed', 'skipped'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_KINDS = ['scheduled', 'manual'] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const LIMITS = {
  SCHEDULES_PER_ORG: 100,
  RECIPIENTS_PER_LIST: 25,
  ALLOWED_DOMAINS: 50,
  SUBJECT_LENGTH: 200,
  NOTE_LENGTH: 2000,
  ATTACHMENT_BYTES: 10 * 1024 * 1024,
  EVERY_N_MAX: 99,
  END_AFTER_MAX: 999,
} as const;

export const SETTINGS_GROUP = 'ob_report_schedules';
export const SETTINGS_ALLOWED_DOMAINS = 'allowed_domains';

export const REPORT_SCHEDULE_ERRORS = {
  SCHEDULE_NOT_FOUND: 'SCHEDULE_NOT_FOUND',
  SAVED_REPORT_REQUIRED: 'SAVED_REPORT_REQUIRED',
  REPORT_TYPE_NOT_SCHEDULABLE: 'REPORT_TYPE_NOT_SCHEDULABLE',
  REPORT_PERIOD_UNSUPPORTED: 'REPORT_PERIOD_UNSUPPORTED',
  REPEAT_INVALID: 'REPEAT_INVALID',
  START_DATE_INVALID: 'START_DATE_INVALID',
  END_INVALID: 'END_INVALID',
  RECIPIENTS_REQUIRED: 'RECIPIENTS_REQUIRED',
  RECIPIENTS_TOO_MANY: 'RECIPIENTS_TOO_MANY',
  RECIPIENT_INVALID: 'RECIPIENT_INVALID',
  RECIPIENT_NOT_ALLOWED: 'RECIPIENT_NOT_ALLOWED',
  FORMAT_REQUIRED: 'FORMAT_REQUIRED',
  SUBJECT_INVALID: 'SUBJECT_INVALID',
  NOTE_TOO_LONG: 'NOTE_TOO_LONG',
  SCHEDULE_LIMIT_REACHED: 'SCHEDULE_LIMIT_REACHED',
  SCHEDULE_ENDED: 'SCHEDULE_ENDED',
  ALLOWED_DOMAIN_INVALID: 'ALLOWED_DOMAIN_INVALID',
  TEST_CLOCK_DISABLED: 'TEST_CLOCK_DISABLED',
  AS_OF_INVALID: 'AS_OF_INVALID',
  SEND_INTERRUPTED: 'SEND_INTERRUPTED',
  /** M7.4d: the saved report is private to another user (same answer as a missing report). */
  SAVED_REPORT_NOT_FOUND: 'SAVED_REPORT_NOT_FOUND',
} as const;
export type ReportScheduleErrorType = keyof typeof REPORT_SCHEDULE_ERRORS;

/** Run-row error codes (stored, not thrown). */
export const RUN_ERRORS = {
  MAIL_NOT_CONFIGURED: 'MAIL_NOT_CONFIGURED',
  MAIL_SEND_FAILED: 'MAIL_SEND_FAILED',
  RECIPIENTS_NOT_ALLOWED: 'RECIPIENTS_NOT_ALLOWED',
  OWNER_NOT_ACTIVE: 'OWNER_NOT_ACTIVE',
  OWNER_NOT_AUTHORISED: 'OWNER_NOT_AUTHORISED',
  REPORT_NOT_FOUND: 'REPORT_NOT_FOUND',
  REPORT_TYPE_NOT_SCHEDULABLE: 'REPORT_TYPE_NOT_SCHEDULABLE',
  /** M7.4d: the saved report is now private to someone other than the user the schedule runs as. */
  REPORT_NOT_VISIBLE: 'REPORT_NOT_VISIBLE',
  REPORT_FAILED: 'REPORT_FAILED',
  ATTACHMENT_TOO_LARGE: 'ATTACHMENT_TOO_LARGE',
  /** The worker stopped between claiming the date and finishing the send. The date is not sent again. */
  RUN_INTERRUPTED: 'RUN_INTERRUPTED',
} as const;

/** A run row still `sending` after this long is treated as interrupted (its date stays claimed). */
export const STALE_SENDING_MS = 60 * 60 * 1000;

export const scheduleError = (
  type: ReportScheduleErrorType,
  payload?: Record<string, unknown>,
  status: HttpStatus = HttpStatus.BAD_REQUEST,
) => new ServiceError(type, REPORT_SCHEDULE_ERRORS[type], payload, status);

export const isDuplicateKey = (err: any): boolean =>
  err?.name === 'UniqueViolationError' ||
  err?.code === 'ER_DUP_ENTRY' ||
  err?.nativeError?.code === 'ER_DUP_ENTRY';
