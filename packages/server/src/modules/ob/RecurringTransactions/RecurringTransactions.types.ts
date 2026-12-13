import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/** Evenbooks B4: recurring transaction templates. See docs/evenbooks/design/b4-recurring.md. */

export const OB_RECURRING_QUEUE = 'ob-recurring-transactions';
export const OB_RECURRING_SCAN_JOB = 'scan-ob-recurring-transactions';
export const OB_RECURRING_TENANT_JOB =
  'process-tenant-ob-recurring-transactions';

export interface ObRecurringTenantJobPayload {
  organizationId: string;
  userId: number;
}

export const RECURRING_TXN_TYPES = [
  'invoice',
  'sales_receipt',
  'estimate',
  'credit_memo',
  'bill',
  'expense',
  'vendor_credit',
  'journal_entry',
  'transfer',
] as const;
export type RecurringTxnType = (typeof RECURRING_TXN_TYPES)[number];

export const SCHEDULE_TYPES = ['scheduled', 'reminder', 'unscheduled'] as const;
export type ScheduleType = (typeof SCHEDULE_TYPES)[number];

export const FREQUENCIES = ['day', 'week', 'month', 'year'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export type TemplateStatus = 'active' | 'paused' | 'completed';

/** Occurrences one template may generate in one scheduler pass. */
export const MAX_OCCURRENCES_PER_PASS = 100;
/** Templates one tenant job processes. */
export const MAX_TEMPLATES_PER_PASS = 200;
/** Consecutive failures after which a template pauses. */
export const MAX_CONSECUTIVE_FAILURES = 5;

export enum RecurringError {
  NOT_FOUND = 'RECURRING_TEMPLATE_NOT_FOUND',
  NAME_EXISTS = 'RECURRING_TEMPLATE_NAME_EXISTS',
  NAME_REQUIRED = 'RECURRING_TEMPLATE_NAME_REQUIRED',
  TXN_TYPE_INVALID = 'RECURRING_TXN_TYPE_INVALID',
  SCHEDULE_TYPE_INVALID = 'RECURRING_SCHEDULE_TYPE_INVALID',
  PAYLOAD_INVALID = 'RECURRING_PAYLOAD_INVALID',
  END_DATE_INVALID = 'RECURRING_END_DATE_INVALID',
  SCHEDULE_REQUIRED = 'RECURRING_SCHEDULE_REQUIRED',
  PAUSED = 'RECURRING_TEMPLATE_PAUSED',
  COMPLETED = 'RECURRING_TEMPLATE_COMPLETED',
  UNSCHEDULED = 'RECURRING_TEMPLATE_UNSCHEDULED',
  NOT_PAUSED = 'RECURRING_TEMPLATE_NOT_PAUSED',
  JOURNAL_UNBALANCED = 'RECURRING_JOURNAL_UNBALANCED',
  ALREADY_GENERATED = 'RECURRING_OCCURRENCE_ALREADY_GENERATED',
}

const MESSAGES: Record<RecurringError, string> = {
  [RecurringError.NOT_FOUND]: 'The recurring template was not found.',
  [RecurringError.NAME_EXISTS]: 'A recurring template with this name exists.',
  [RecurringError.NAME_REQUIRED]: 'Template name is required.',
  [RecurringError.TXN_TYPE_INVALID]: 'This transaction type cannot recur.',
  [RecurringError.SCHEDULE_TYPE_INVALID]:
    'Type must be scheduled, reminder or unscheduled.',
  [RecurringError.PAYLOAD_INVALID]: 'The template transaction is invalid.',
  [RecurringError.END_DATE_INVALID]:
    'The end date must be on or after the start date.',
  [RecurringError.SCHEDULE_REQUIRED]:
    'Scheduled and reminder templates need an interval and a start date.',
  [RecurringError.PAUSED]: 'The recurring template is paused.',
  [RecurringError.COMPLETED]: 'The recurring template has ended.',
  [RecurringError.UNSCHEDULED]:
    'Unscheduled templates have no next occurrence. Use the template instead.',
  [RecurringError.NOT_PAUSED]: 'The recurring template is not paused.',
  [RecurringError.JOURNAL_UNBALANCED]:
    'Journal entry debits and credits must be equal.',
  [RecurringError.ALREADY_GENERATED]:
    'This occurrence has already been generated.',
};

export const recurringError = (code: RecurringError, payload?: unknown) =>
  new ServiceError(
    code,
    MESSAGES[code],
    payload,
    code === RecurringError.NOT_FOUND
      ? HttpStatus.NOT_FOUND
      : code === RecurringError.ALREADY_GENERATED
        ? HttpStatus.CONFLICT
        : HttpStatus.BAD_REQUEST,
  );

export const isDuplicateKey = (e: any): boolean =>
  (e?.nativeError?.code || e?.code) === 'ER_DUP_ENTRY' ||
  e?.name === 'UniqueViolationError';

/**
 * MySQL lock conflicts between concurrent creates of one occurrence. Two transactions inserting the
 * same unique run key can deadlock (each waits on the other's gap lock); InnoDB rolls one back.
 */
export const isLockConflict = (e: any): boolean =>
  ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(
    e?.nativeError?.code || e?.code,
  );
