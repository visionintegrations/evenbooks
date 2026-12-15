/**
 * M8 P9a data seam (design/m8-p9-small-items.md): classes and locations, the audit log and list export.
 * `listsDs()` picks the sample-data mock or the engine at call time, exactly like `ds()`.
 */
import { mockLists } from '@/mocks/lists';
import { isSampleData } from '../source';
import { engineLists } from './engine';
import type {
  AuditFilterOptions,
  AuditLogPage,
  AuditLogQuery,
  DimensionKind,
  DimensionRow,
  ExportFormat,
} from './types';

export interface ListsSource {
  /** Active options, or every option when `includeInactive`. Fails when tracking for that dimension is off. */
  dimensionOptions(kind: DimensionKind, includeInactive: boolean): Promise<DimensionRow[]>;
  createDimensionOption(kind: DimensionKind, name: string): Promise<DimensionRow>;
  /** Rename and/or (de)activate. There is no delete: posted lines may carry the option. */
  editDimensionOption(
    kind: DimensionKind,
    id: string,
    patch: { name?: string; active?: boolean },
  ): Promise<DimensionRow>;
  auditLogs(query: AuditLogQuery): Promise<AuditLogPage>;
  auditFilterOptions(): Promise<AuditFilterOptions>;
  /** The engine's export of one list (CSV or Excel). Not available on sample data. */
  exportList(resource: string, format: ExportFormat): Promise<Blob>;
}

export function listsDs(): ListsSource {
  return isSampleData() ? mockLists : engineLists;
}
