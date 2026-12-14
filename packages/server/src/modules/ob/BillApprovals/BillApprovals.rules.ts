import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/**
 * Evenbooks M7.4b: the bill approval decision table, pure so it is unit-tested on its own.
 * Money is compared in integer thousandths (the DECIMAL(13,3) scale), never as floats.
 */

export type BillApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'withdrawn'
  | 'bypassed';

export const BILL_APPROVAL_SETTINGS_GROUP = 'ob_bill_approval';

export interface BillApprovalSettings {
  enabled: boolean;
  /** Base-currency amount as a decimal string ("1000.00"). */
  threshold: string;
  allowSelfApproval: boolean;
  /** The org's base currency (read with the settings; not stored in the group). */
  baseCurrency?: string | null;
}

export const DEFAULT_BILL_APPROVAL_SETTINGS: BillApprovalSettings = {
  enabled: false,
  threshold: '0',
  allowSelfApproval: false,
};

export const BILL_APPROVAL_ERRORS = {
  REQUIRED: 'BILL_APPROVAL_REQUIRED',
  NOT_PENDING: 'BILL_APPROVAL_NOT_PENDING',
  SELF_FORBIDDEN: 'BILL_APPROVAL_SELF_FORBIDDEN',
  FORBIDDEN: 'BILL_APPROVAL_FORBIDDEN',
  NOT_DRAFT: 'BILL_NOT_DRAFT',
  NOTE_REQUIRED: 'BILL_APPROVAL_NOTE_REQUIRED',
  STALE: 'BILL_APPROVAL_STALE',
  THRESHOLD_INVALID: 'BILL_APPROVAL_THRESHOLD_INVALID',
  AMOUNT_INVALID: 'BILL_APPROVAL_AMOUNT_INVALID',
} as const;

const MESSAGES: Record<string, string> = {
  BILL_APPROVAL_REQUIRED:
    'This bill needs approval before it can be posted. Save it as a draft and submit it for approval.',
  BILL_APPROVAL_NOT_PENDING: 'This bill is not waiting for approval.',
  BILL_APPROVAL_SELF_FORBIDDEN:
    'You entered or submitted this bill, so someone else must approve it.',
  BILL_APPROVAL_FORBIDDEN: 'You do not have permission to approve bills.',
  BILL_NOT_DRAFT: 'Only a draft (unposted) bill can be submitted or approved.',
  BILL_APPROVAL_NOTE_REQUIRED: 'Enter a reason for rejecting the bill.',
  BILL_APPROVAL_STALE:
    'The bill changed after it was submitted (amount, vendor or currency). Submit it for approval again.',
  BILL_APPROVAL_THRESHOLD_INVALID:
    'The approval amount must be a non-negative amount with at most 2 decimals.',
  BILL_APPROVAL_AMOUNT_INVALID:
    "This bill's total can't be read as an amount (or is too large), so it can't be submitted or approved. Check the lines and the exchange rate.",
};

const STATUS: Record<string, HttpStatus> = {
  BILL_APPROVAL_REQUIRED: HttpStatus.BAD_REQUEST,
  BILL_APPROVAL_NOT_PENDING: HttpStatus.CONFLICT,
  BILL_APPROVAL_SELF_FORBIDDEN: HttpStatus.FORBIDDEN,
  BILL_APPROVAL_FORBIDDEN: HttpStatus.FORBIDDEN,
  BILL_NOT_DRAFT: HttpStatus.CONFLICT,
  BILL_APPROVAL_STALE: HttpStatus.CONFLICT,
};

export const approvalError = (
  code: (typeof BILL_APPROVAL_ERRORS)[keyof typeof BILL_APPROVAL_ERRORS],
  payload?: unknown,
) =>
  new ServiceError(
    code,
    MESSAGES[code],
    payload,
    STATUS[code] ?? HttpStatus.BAD_REQUEST,
  );

const DECIMAL = /^-?\d+(\.\d+)?$/;

/** A money value as integer thousandths. Decimal strings are parsed exactly; numbers are rounded. */
export function toMilli(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'string' && DECIMAL.test(value.trim())) {
    const [int, frac = ''] = value.trim().replace('-', '').split('.');
    const milli =
      Number(int) * 1000 +
      Number((frac + '000').slice(0, 3)) +
      (Number(frac[3] ?? 0) >= 5 ? 1 : 0);
    return value.trim().startsWith('-') ? -milli : milli;
  }
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1000) : 0;
}

/** Largest magnitude a DECIMAL(13,3) column holds, in thousandths (9,999,999,999.999). */
export const MAX_DECIMAL_13_3_MILLI = 9_999_999_999_999;

/** True when a thousandths amount can be stored in a DECIMAL(13,3) column. */
export const fitsDecimal13_3 = (milli: number): boolean =>
  Number.isFinite(milli) && Math.abs(milli) <= MAX_DECIMAL_13_3_MILLI;

/**
 * Refuses (BILL_APPROVAL_AMOUNT_INVALID) a bill whose total, in thousandths, is not finite or does not
 * fit DECIMAL(13,3). The gate runs this before deciding on approval, so such a bill is never saved.
 */
export function assertApprovalAmount(
  totalMilli: number,
  baseTotalMilli: number,
): void {
  if (!fitsDecimal13_3(totalMilli) || !fitsDecimal13_3(baseTotalMilli)) {
    throw approvalError(BILL_APPROVAL_ERRORS.AMOUNT_INVALID);
  }
}

/** Thousandths back to a decimal string with 3 places ("1000.000"). */
export const milliToDecimal = (milli: number): string => {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(Math.round(milli));
  return `${sign}${Math.floor(abs / 1000)}.${String(abs % 1000).padStart(3, '0')}`;
};

/** A document total in the base currency, in thousandths. */
export const baseMilli = (total: unknown, exchangeRate: unknown): number => {
  const rate = Number(exchangeRate) || 1;
  return Math.round(toMilli(total) * rate);
};

/**
 * The amount the threshold is measured on: the base total, but never less than the bill-currency
 * total. The exchange rate comes from the request (upstream only checks it is positive), so a rate
 * below 1 must not shrink a bill under the threshold. Conservative for currencies worth less than
 * the base currency (their bills reach the threshold sooner).
 */
export const thresholdMilli = (
  scope: Pick<BillScope, 'totalMilli' | 'baseTotalMilli'>,
): number => Math.max(scope.totalMilli, scope.baseTotalMilli);

/** Validates and normalizes a threshold: non-negative, at most 2 decimals, at most 13 digits. */
export function normalizeThreshold(value: unknown): string {
  const s = typeof value === 'number' ? String(value) : String(value ?? '');
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(s.trim())) {
    throw approvalError(BILL_APPROVAL_ERRORS.THRESHOLD_INVALID);
  }
  const [int, frac = ''] = s.trim().split('.');
  return `${Number(int)}.${(frac + '00').slice(0, 2)}`;
}

/** Does a bill of this base-currency total need approval before it posts? (`>=` the threshold.) */
export function needsApproval(
  settings: BillApprovalSettings,
  baseTotalMilli: number,
): boolean {
  return settings.enabled && baseTotalMilli >= toMilli(settings.threshold);
}

export interface LatestApproval {
  status: BillApprovalStatus;
  amount: number | string;
  baseAmount?: number | string | null;
  vendorId?: number | string | null;
  currencyCode?: string | null;
}

/** What an approval is bound to: the vendor, the currency and the amounts. */
export interface BillScope {
  totalMilli: number;
  baseTotalMilli: number;
  vendorId: number | string | null | undefined;
  currencyCode: string | null | undefined;
}

const sameParty = (
  a: { vendorId?: number | string | null; currencyCode?: string | null },
  b: { vendorId?: number | string | null; currencyCode?: string | null },
) =>
  Number(a.vendorId ?? 0) === Number(b.vendorId ?? 0) &&
  (a.currencyCode || null) === (b.currencyCode || null);

const approvedBase = (latest: LatestApproval) =>
  toMilli(latest.baseAmount ?? latest.amount);

/**
 * The latest row authorizes posting this bill: approved (or bypassed) for the same vendor and
 * currency, for a base-currency amount at least the bill's base total and for a bill-currency
 * amount at least the bill's total (so a larger amount at a smaller entered rate is not covered).
 */
export function authorizes(
  latest: LatestApproval | null | undefined,
  scope: BillScope,
): boolean {
  return (
    !!latest &&
    (latest.status === 'approved' || latest.status === 'bypassed') &&
    sameParty(latest, scope) &&
    approvedBase(latest) >= scope.baseTotalMilli &&
    toMilli(latest.amount) >= scope.totalMilli
  );
}

/** The pending request still describes the bill exactly (approve refuses otherwise). */
export function matchesPending(latest: LatestApproval, scope: BillScope) {
  return (
    sameParty(latest, scope) &&
    toMilli(latest.amount) === scope.totalMilli &&
    approvedBase(latest) === scope.baseTotalMilli
  );
}

/** May the bill be opened (posted) now? */
export function canOpen(
  settings: BillApprovalSettings,
  input: BillScope & { latest?: LatestApproval | null },
): boolean {
  return (
    !needsApproval(settings, thresholdMilli(input)) ||
    authorizes(input.latest, input)
  );
}

export type EditDecision = 'allow' | 'require' | 'auto-approve';

/**
 * Editing a bill:
 * - draft stays draft: allowed (drafts post nothing);
 * - draft to open: as `canOpen`;
 * - an open bill (it cannot be un-posted upstream): allowed unless the vendor or currency changes or
 *   the new base total exceeds what was authorized (the latest approved/bypassed row, else the old
 *   bill, since it posted legitimately), and the new base total reaches the threshold. Then an
 *   approver may auto-approve in the same transaction; anyone else is refused.
 */
export function editDecision(
  settings: BillApprovalSettings,
  input: {
    oldOpen: boolean;
    newOpen: boolean;
    old: BillScope;
    next: BillScope;
    latest?: LatestApproval | null;
    actorMayApprove: boolean;
  },
): EditDecision {
  if (!needsApproval(settings, thresholdMilli(input.next))) return 'allow';
  if (!input.oldOpen) {
    if (!input.newOpen) return 'allow';
    return authorizes(input.latest, input.next) ? 'allow' : 'require';
  }
  const latest = input.latest;
  const authorized =
    latest && (latest.status === 'approved' || latest.status === 'bypassed')
      ? latest
      : {
          status: 'approved' as const,
          amount: milliToDecimal(input.old.totalMilli),
          baseAmount: milliToDecimal(input.old.baseTotalMilli),
          vendorId: input.old.vendorId,
          currencyCode: input.old.currencyCode,
        };
  if (authorizes(authorized, input.next)) return 'allow';
  return input.actorMayApprove ? 'auto-approve' : 'require';
}

/**
 * Self-approval: whoever created the bill (`createdBy`, from its immutable `created` audit-log row),
 * last edited it (the engine overwrites `bills.user_id` with the editor on every save) or submitted
 * it may not approve it unless the org allows it.
 */
export function isSelfApproval(
  actorId: number | null | undefined,
  enteredBy: number | null | undefined,
  requestedBy: number | null | undefined,
  createdBy?: number | null,
): boolean {
  if (!actorId) return false;
  return (
    actorId === enteredBy || actorId === requestedBy || actorId === createdBy
  );
}
