export type {
  ImportInput,
  QboCommitResult,
  QboCommitRow,
  QboPlan,
  QboPlanAction,
  QboPlanRow,
  QboResource,
  QboRowError,
} from '@/data/engine/qboImport';
import type { QboResource } from '@/data/engine/qboImport';

/** One issue on a preview row, as the check step shows it. */
export interface RowIssue {
  kind: 'error' | 'warning';
  text: string;
}

/** What the user can do with one data type (UI only; the engine still checks). */
export interface ResourceAbility {
  /** Upload and check a file (dry run). */
  check: boolean;
  /** Import the checked rows (commit). */
  commit: boolean;
}

export type ImportAbilities = Record<QboResource, ResourceAbility> & { openingBalances: boolean };

/** Status badge for a step in this browser session. */
export type StepStatus = { state: 'checked' } | { state: 'imported'; count: number };

/** A preview column: label and how to read it from the row's `data`. */
export interface PreviewColumn {
  label: string;
  /** keys tried in order on `data` */
  keys: string[];
  money?: boolean;
  /** G38 slice 4: display text for coded values (e.g. the rate source). */
  labels?: Record<string, string>;
  /** G38 slice 4: shown only when some row is in a foreign currency (`data.rateSource` other than home). */
  foreignOnly?: boolean;
}

export interface FieldSpec {
  field: string;
  label: string;
  required?: boolean;
  /** Grouped reports name it in a heading row above each block instead of a column (engine `groupField`). */
  fromGroupRows?: boolean;
}

export interface ImportStep {
  resource: QboResource;
  /** 1-based position on the hub */
  order: number;
  title: string;
  /** Lower-case plural for sentences: "customers", "products and services" */
  noun: string;
  /** The QuickBooks Online report or list to export (name only). */
  exportHint: string;
  /** Engine permission subject(s) */
  subject: string;
  /** Invoices and bills post to Opening Balance Equity, so they also need journal rights. */
  needsJournal: boolean;
  conversionDateRequired: boolean;
  /** G38 transaction imports: one row per line, no conversion date. */
  transactions?: boolean;
  /** G38 slice 2 lists (item categories, tax rates): one row per record, no conversion date. */
  plainList?: boolean;
  fields: FieldSpec[];
  preview: PreviewColumn[];
}
