/** M7.4d custom report builder: the engine's spec and catalogue, plus the builder's UI state. */
import type { ReportTable } from '@/features/reports/report-model';

export type Source = 'transactions' | 'customers' | 'vendors' | 'items';
export type FilterOp =
  'eq' | 'neq' | 'in' | 'contains' | 'gte' | 'lte' | 'between' | 'is_empty' | 'not_empty';
export type FilterKind = 'ids' | 'enum' | 'text' | 'date' | 'number' | 'none';
export type FilterValue = string | number | Array<string | number>;

export interface BuilderField {
  key: string;
  label: string;
  type: 'text' | 'date' | 'money' | 'number' | 'boolean';
  filterKind: FilterKind;
  groupable: boolean;
  aggregations: Array<'sum' | 'count'>;
  custom: boolean;
  options?: Array<{ value: string; label: string }>;
}

export interface SpecFilter {
  field: string;
  op: FilterOp;
  value?: FilterValue;
}

export interface SpecPivot {
  rowField: string;
  columnField: string;
  measure: string | null;
  aggregate: 'sum' | 'count';
}

export interface ReportSpec {
  source: Source;
  columns: string[];
  filters: SpecFilter[];
  groupBy: string[];
  sort: Array<{ field: string; direction: 'asc' | 'desc' }>;
  pivot: SpecPivot | null;
  detail: boolean;
  basis?: 'accrual' | 'cash';
  dateRange?: { preset?: string; from?: string; to?: string };
  title?: string;
}

/** One filter chip in the builder (a spec filter with a stable id). */
export interface FilterChip extends SpecFilter {
  id: string;
}

export interface BuilderState {
  source: Source;
  columns: string[];
  filters: FilterChip[];
  groupBy: string[];
  sort: Array<{ field: string; direction: 'asc' | 'desc' }>;
  pivot: SpecPivot | null;
  detail: boolean;
  basis: 'accrual' | 'cash';
  /** Period preset value (`custom` uses from/to). */
  period: string;
  from: string;
  to: string;
  title: string;
}

export interface ReportGroup {
  id: number;
  name: string;
}

export interface SaveInput {
  name: string;
  groupId: number | null;
  shared: boolean;
  spec: ReportSpec;
}

export interface SavedBuilderReport extends SaveInput {
  id: number;
}

export type ExportKind = 'pdf' | 'xlsx' | 'csv';

export interface ReportBuilderSource {
  fields(source: Source): Promise<BuilderField[]>;
  run(spec: ReportSpec): Promise<ReportTable>;
  exportFile(spec: ReportSpec, kind: ExportKind): Promise<Blob>;
  groups(): Promise<ReportGroup[]>;
  createGroup(name: string): Promise<ReportGroup>;
  getSaved(id: number): Promise<SavedBuilderReport>;
  save(input: SaveInput, id?: number): Promise<SavedBuilderReport>;
}
