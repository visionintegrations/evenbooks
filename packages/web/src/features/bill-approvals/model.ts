/**
 * Bill approvals (M7.4b): pure rules the bill list and form share. The engine is the authority (it refuses to post
 * a bill that needs approval); these only decide labels and which save path the form takes.
 */
import { toCents } from '@/lib/api/normalize';
import type { Cents } from '@/lib/money';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'bypassed';

export interface ApprovalSettings {
  enabled: boolean;
  /** Base-currency amount, as the engine's decimal string ("1000.00"). */
  threshold: string;
  allowSelfApproval: boolean;
}

export type Tone = 'neutral' | 'primary' | 'positive' | 'warning' | 'danger' | 'info';

/** The chip for a bill's latest approval row; null when there is nothing to show. */
export function approvalChip(
  status: ApprovalStatus | null | undefined,
): { label: string; tone: Tone } | null {
  switch (status) {
    case 'pending':
      return { label: 'Pending approval', tone: 'warning' };
    case 'approved':
      return { label: 'Approved', tone: 'positive' };
    case 'rejected':
      return { label: 'Rejected', tone: 'danger' };
    default:
      return null;
  }
}

/** History row label, for the approval history list. */
export function historyLabel(status: ApprovalStatus): string {
  return {
    pending: 'Submitted for approval',
    approved: 'Approved',
    rejected: 'Rejected',
    withdrawn: 'Withdrawn from approval',
    bypassed: 'Posted without approval',
  }[status];
}

export const thresholdCents = (s: ApprovalSettings): Cents => toCents(s.threshold);

/**
 * Does saving this bill need approval first? Only for a bill that is not posted yet: an open bill is edited in
 * place and the engine decides (an approver's edit is re-approved, anyone else is refused).
 */
export function needsApproval(
  settings: ApprovalSettings | null | undefined,
  totalCents: Cents,
  alreadyPosted: boolean,
): boolean {
  if (!settings?.enabled || alreadyPosted) return false;
  return totalCents >= thresholdCents(settings);
}

/** The form's primary button label. */
export function primaryLabel(approval: boolean, saving: boolean): string {
  if (saving) return 'Saving…';
  return approval ? 'Save and submit for approval' : 'Save and close';
}

/** Validates the threshold the settings editor sends: non-negative, at most 2 decimals. */
export function thresholdError(value: string): string | null {
  return /^\d{1,10}(\.\d{1,2})?$/.test(value.trim()) ? null : 'Enter an amount such as 1000 or 1000.00';
}
