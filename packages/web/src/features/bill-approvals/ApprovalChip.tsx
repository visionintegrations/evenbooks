import { Badge } from '@/components/ui/misc';
import { approvalChip, type ApprovalStatus } from './model';

export function ApprovalChip({ status }: { status: ApprovalStatus | null | undefined }) {
  const chip = approvalChip(status);
  return chip ? <Badge tone={chip.tone}>{chip.label}</Badge> : null;
}
