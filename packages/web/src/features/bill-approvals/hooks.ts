import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useIsSampleData } from '@/data/use-sample-data';
import { getApprovalSettings, getBillApprovals, listApprovals } from './api';
import type { ApprovalStatus } from './model';

/** Under ['bills'], so the bill save invalidation (PURCHASE_KEYS) refreshes approvals too. */
export const APPROVAL_KEYS = {
  all: ['bills', 'approvals'] as const,
  settings: ['bills', 'approvals', 'settings'] as const,
  list: ['bills', 'approvals', 'list'] as const,
  one: (id: string) => ['bills', 'approvals', 'one', id] as const,
};

/** Bill approval settings; disabled on sample data (approvals are an engine feature). */
export function useApprovalSettings() {
  const sample = useIsSampleData();
  return useQuery({
    queryKey: APPROVAL_KEYS.settings,
    queryFn: getApprovalSettings,
    enabled: !sample,
    retry: false,
    staleTime: 60_000,
  });
}

export function useBillApprovals(billId: string | null) {
  const sample = useIsSampleData();
  return useQuery({
    queryKey: APPROVAL_KEYS.one(billId ?? ''),
    queryFn: () => getBillApprovals(billId as string),
    enabled: !sample && Boolean(billId),
    retry: false,
  });
}

/** billId -> latest approval status, for the bill list. Empty on sample data or when the engine lacks the module. */
export function useApprovalStatuses(): Map<string, ApprovalStatus> {
  const sample = useIsSampleData();
  const query = useQuery({
    queryKey: APPROVAL_KEYS.list,
    queryFn: () => listApprovals(),
    enabled: !sample,
    retry: false,
  });
  return useMemo(
    () => new Map((query.data ?? []).map((r) => [String(r.billId), r.status] as const)),
    [query.data],
  );
}
