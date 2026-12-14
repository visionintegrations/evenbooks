import type { EstimateStatus } from '@/data/sales-docs';
import type { StatusTone } from '@/features/invoices/invoice-schema';
import { daysBetween, todayIso } from '@/lib/dates';

const LABELS: Record<EstimateStatus, string> = {
  pending: 'Pending',
  accepted: 'Accepted',
  rejected: 'Rejected',
  closed: 'Closed',
  converted: 'Converted',
};

/** Estimates list / form status (spec 3.2): the status word, "Partially invoiced", and an expiry hint. */
export function estimateStatus(
  e: { status: EstimateStatus; partiallyInvoiced: boolean; expirationDate?: string },
  today = todayIso(),
): { label: string; tone: StatusTone } {
  if (e.status === 'converted') return { label: LABELS.converted, tone: 'positive' };
  if (e.status === 'closed') return { label: LABELS.closed, tone: 'neutral' };
  if (e.status === 'rejected') return { label: LABELS.rejected, tone: 'danger' };
  if (e.partiallyInvoiced) return { label: 'Partially invoiced', tone: 'info' };
  if (e.status === 'accepted') return { label: LABELS.accepted, tone: 'positive' };
  if (e.expirationDate && daysBetween(today, e.expirationDate) < 0)
    return { label: 'Expired', tone: 'warning' };
  return { label: LABELS.pending, tone: 'neutral' };
}

/** "Update status" choices. Converted is never offered: the engine sets it when the estimate is invoiced. */
export function statusChoices(
  current: EstimateStatus,
): { value: Exclude<EstimateStatus, 'converted'>; label: string }[] {
  if (current === 'converted') return [];
  return (['pending', 'accepted', 'rejected', 'closed'] as const)
    .filter((s) => s !== current)
    .map((value) => ({ value, label: LABELS[value] }));
}

/** An estimate can be invoiced (in full or in part) until it is converted, closed or rejected. */
export function canInvoice(status: EstimateStatus): boolean {
  return status === 'pending' || status === 'accepted';
}

/** Only an open estimate gets a customer acceptance link. */
export function canShareLink(status: EstimateStatus): boolean {
  return status === 'pending' || status === 'accepted' || status === 'rejected';
}
