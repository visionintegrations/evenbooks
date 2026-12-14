/**
 * Evenbooks M3: tie-out report types. See docs/evenbooks/design/m3-tie-out.md.
 */
export const TIE_OUT_REPORTS = [
  'trial-balance',
  'profit-loss',
  'balance-sheet',
  'ar-aging',
  'ap-aging',
] as const;
export type TieOutReport = (typeof TIE_OUT_REPORTS)[number];

export const isTieOutReport = (value: unknown): value is TieOutReport =>
  typeof value === 'string' &&
  (TIE_OUT_REPORTS as readonly string[]).includes(value);

export const isAgingReport = (report: TieOutReport) =>
  report === 'ar-aging' || report === 'ap-aging';

/** True for reports dated "as of" one day (TB, BS, aging); P&L has a range. */
export const isAsOfReport = (report: TieOutReport) => report !== 'profit-loss';

export type TieOutBasis = 'accrual' | 'cash';

/** Columns compared per report (our own labels). */
export const REPORT_COLUMNS: Record<TieOutReport, string[]> = {
  'trial-balance': ['Debit', 'Credit'],
  'profit-loss': ['Total'],
  'balance-sheet': ['Total'],
  'ar-aging': ['Current', '1-30', '31-60', '61-90', '91+', 'Total'],
  'ap-aging': ['Current', '1-30', '31-60', '61-90', '91+', 'Total'],
};

export type QboLineKind = 'line' | 'total' | 'computed';

/** One parsed row of an uploaded export. Amounts are cents as decimal strings ("123456" = 1,234.56). */
export interface QboLine {
  key: string;
  row: number;
  label: string;
  /** Account/contact name with a leading or trailing account number removed. */
  name: string;
  number: string | null;
  /** Full-name candidates built from the heading stack, longest first ("Parent:Child", then "Child"). */
  candidates: string[];
  /** Headings above the row, outermost first. */
  sections: string[];
  kind: QboLineKind;
  /** For total/computed rows: the normalised report total it stands for, when we know it. */
  totalKey: string | null;
  cents: string[];
}

export interface ParsedReport {
  report: TieOutReport;
  company: string | null;
  title: string | null;
  dateLine: string | null;
  fromDate: string | null;
  toDate: string | null;
  basis: TieOutBasis;
  columns: string[];
  lines: QboLine[];
}

export interface EngineAccount {
  id: number;
  name: string;
  fullName: string;
  code: string | null;
  slug: string | null;
}

export interface EngineContact {
  id: number | null;
  name: string;
}

/** The Evenbooks side of a report, flattened: own amounts per account/contact plus named totals, in cents. */
export interface EngineReport {
  /** account id or contact display name -> own amount per compared column. */
  accounts: Map<number, bigint[]>;
  contacts: Map<string, bigint[]>;
  totals: Record<string, bigint[]>;
  /** Account ids / contact names whose amount had a non-zero third decimal. */
  subCent: Set<string>;
  /** Balance-sheet net income (computed, not an account). */
  netIncome?: bigint;
}

export type MatchRule =
  | 'manual'
  | 'external-id'
  | 'fixed'
  | 'name'
  | 'leaf-name'
  | 'number'
  | 'total'
  | 'combined';

export interface TieOutLine {
  qbo_key: string;
  qbo_label: string;
  section: string;
  kind: QboLineKind | 'combined';
  account_id: number | null;
  contact_id: number | null;
  evenbooks_label: string | null;
  match_rule: MatchRule | null;
  qbo: string[];
  evenbooks: string[];
  diff: string[];
  status: 'match' | 'diff' | 'unmatched';
  notes: string[];
}

export interface TieOutTotal {
  key: string;
  label: string;
  qbo: string[] | null;
  evenbooks: string[];
  diff: string[] | null;
  status: 'match' | 'diff' | 'missing';
}

export interface TieOutResult {
  report: TieOutReport;
  from_date: string | null;
  to_date: string;
  basis: TieOutBasis;
  columns: string[];
  ties: boolean;
  lines: TieOutLine[];
  totals: TieOutTotal[];
  unmatched_qbo: TieOutLine[];
  unmatched_evenbooks: Array<{
    account_id: number | null;
    contact_id: number | null;
    label: string;
    evenbooks: string[];
  }>;
  counts: {
    lines: number;
    matched: number;
    differences: number;
    unmatched_qbo: number;
    unmatched_evenbooks: number;
  };
  warnings: string[];
}
