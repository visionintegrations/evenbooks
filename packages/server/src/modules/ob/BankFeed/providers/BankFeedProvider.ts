import type { CsvMapping, StatementRow } from '../parsers/types';

/**
 * Evenbooks C1 provider seam. A provider either parses a statement file (`kind: 'file'`) or syncs
 * lines from a live aggregator (`kind: 'aggregator'`). Both end as engine uncategorized bank lines.
 */
export interface StatementFile {
  content: string;
  fileName?: string;
  format?: 'ofx' | 'csv';
  csv?: CsvMapping;
}

export interface ParsedStatement {
  format: 'ofx' | 'csv';
  rows: StatementRow[];
  /** CSV: header columns and a few sample rows for the mapping step. */
  columns?: string[];
  sample?: Array<Record<string, string>>;
  /** CSV without a mapping: nothing parsed yet, show the mapping step. */
  needsMapping?: boolean;
  ledgerBalanceMilli?: number | null;
  ledgerBalanceDate?: string | null;
  warnings?: string[];
}

export interface BankFeedProviderInfo {
  id: string;
  label: string;
  kind: 'file' | 'aggregator';
  enabled: boolean;
  /** Why it is off, for the "Manage connections" screen. */
  note?: string;
}

export interface BankFeedProvider {
  readonly id: string;
  readonly label: string;
  readonly kind: 'file' | 'aggregator';
  isEnabled(): boolean;
  note?(): string | undefined;
}

export interface FileBankFeedProvider extends BankFeedProvider {
  readonly kind: 'file';
  parse(file: StatementFile): ParsedStatement;
}

export interface AggregatorBankFeedProvider extends BankFeedProvider {
  readonly kind: 'aggregator';
  /** Pulls new lines for a linked account. Implemented by the engine's own sync for Plaid. */
  sync?(accountId: number): Promise<void>;
}
