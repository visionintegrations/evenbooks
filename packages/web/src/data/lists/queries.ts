/** TanStack Query definitions for M8 P9a (keys start with 'lists-p9'). */
import { queryOptions } from '@tanstack/react-query';
import { listsDs } from './source';
import type { AuditLogQuery, DimensionKind } from './types';

export const listKeys = {
  dimensionOptions: (kind: DimensionKind) => ['lists-p9', 'dimension-options', kind] as const,
  audit: ['lists-p9', 'audit-log'] as const,
};

export const listsQ = {
  dimensionOptions: (kind: DimensionKind, includeInactive: boolean) =>
    queryOptions({
      queryKey: [...listKeys.dimensionOptions(kind), includeInactive],
      queryFn: () => listsDs().dimensionOptions(kind, includeInactive),
    }),
  auditLogs: (query: AuditLogQuery) =>
    queryOptions({ queryKey: [...listKeys.audit, query], queryFn: () => listsDs().auditLogs(query) }),
  auditFilterOptions: () =>
    queryOptions({
      queryKey: [...listKeys.audit, 'filter-options'],
      queryFn: () => listsDs().auditFilterOptions(),
      staleTime: 5 * 60_000,
    }),
};
