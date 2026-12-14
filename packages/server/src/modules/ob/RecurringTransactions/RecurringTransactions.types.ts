import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/** Evenbooks B4: recurring transaction templates. See docs/evenbooks/design/b4-recurring.md. */

export const OB_RECURRING_QUEUE = 'ob-recurring-transactions';
export const OB_RECURRING_SCAN_JOB = 'scan-ob-recurring-transactions';
export const OB_RECURRING_TENANT_JOB =
  'process-tenant-ob-recurring-transactions';

/**
 * Emitted (awaited) with the validated create DTO just before a template's transaction is created.
 * Listeners may adjust the DTO; the M7.4b bill approval gate uses it to save a bill over the approval
 * threshold as a draft and submit it for approval instead of failing the run.
 */
export const OB_RECURRING_PREPARING = 'ob.recurring.preparing';

export interface ObRecurringPreparingPayload {
  txnType: string;
  template: { id: number; createdBy?: number | null };
  dto: Record<string, any>;
}

/** Only the tenant: the processor resolves the acting user itself and never trusts one from the job. */
export interface ObRecurringTenantJobPayload {
  organizationId: string;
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
  RUN_NOT_RECORDED = 'RECURRING_RUN_NOT_RECORDED',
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
  [RecurringError.RUN_NOT_RECORDED]:
    'The transaction was created but its recurring run could not be recorded. Check for a duplicate.',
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
 * Failures that will repeat on every scan until someone changes the data: the engine rejected the
 * transaction (a ServiceError, e.g. a closed period or a deleted contact), the payload no longer
 * validates, or a referenced record is gone (Objection NotFoundError). Anything else (connection,
 * timeout, lock) is transient and retried.
 */
export const isTerminalError = (e: any): boolean => {
  if (!e || isLockConflict(e) || isDuplicateKey(e)) return false;
  if (e.name === 'NotFoundError') return true;
  if (typeof e.errorType === 'string' && e.errorType) {
    const status = Number(e.httpStatus ?? e.getStatus?.() ?? 400);
    return status < 500;
  }
  return false;
};

/**
 * MySQL lock conflicts between concurrent creates of one occurrence. Two transactions inserting the
 * same unique run key can deadlock (each waits on the other's gap lock); InnoDB rolls one back.
 */
export const isLockConflict = (e: any): boolean =>
  ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(
    e?.nativeError?.code || e?.code,
  );
