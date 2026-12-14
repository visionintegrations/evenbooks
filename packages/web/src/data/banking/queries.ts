/** React Query options for the banking screens (C1). Keys all start with `banking` so one invalidation refreshes them. */
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { bankingDs } from './source';
import type { FeedStatus } from './types';

export const bq = {
  providers: () =>
    queryOptions({
      queryKey: ['banking', 'providers'],
      queryFn: () => bankingDs().providers(),
      staleTime: 60_000,
    }),
  accounts: () => queryOptions({ queryKey: ['banking', 'accounts'], queryFn: () => bankingDs().accounts() }),
  transactions: (accountId: string, status: FeedStatus) =>
    queryOptions({
      queryKey: ['banking', 'transactions', accountId, status],
      queryFn: () => bankingDs().transactions(accountId, status),
      enabled: !!accountId,
    }),
  matches: (lineId: string) =>
    queryOptions({ queryKey: ['banking', 'matches', lineId], queryFn: () => bankingDs().matches(lineId) }),
  rules: () => queryOptions({ queryKey: ['banking', 'rules'], queryFn: () => bankingDs().rules() }),
  reconciliations: (accountId: string) =>
    queryOptions({
      queryKey: ['banking', 'reconciliations', accountId],
      queryFn: () => bankingDs().reconciliations(accountId),
      enabled: !!accountId,
    }),
  reconciliation: (recId: string) =>
    queryOptions({
      queryKey: ['banking', 'reconciliation', recId],
      queryFn: () => bankingDs().reconciliation(recId),
    }),
  report: (recId: string) =>
    queryOptions({ queryKey: ['banking', 'report', recId], queryFn: () => bankingDs().report(recId) }),
};

/** Refresh every banking query plus the screens that show bank balances. */
export function invalidateBanking(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ['banking'] });
  void qc.invalidateQueries({ queryKey: ['accounts'] });
  void qc.invalidateQueries({ queryKey: ['dashboard'] });
}
