/**
 * M2 opening balances (design/m2-opening-balance-web.md). Every amount is integer cents; dates are `YYYY-MM-DD`.
 * Engine and sample sources both implement `OpeningBalancesSource`.
 */
import type { Cents } from '@/lib/money';
import type { ClosingDateSettings } from '@/data/types';

export interface OpeningLineInput {
  accountId: string;
  debit: Cents;
  credit: Cents;
}

export interface OpeningBalancesInput {
  conversionDate: string;
  lines: OpeningLineInput[];
  /** Post although earlier-dated transactions exist or A/R / A/P differ from the imported open items. */
  force?: boolean;
}

export interface OpeningPreviewLine {
  accountId: string;
  accountName: string;
  debit: Cents;
  credit: Cents;
}

export interface OpeningPlanError {
  code: string;
  message: string;
  /** 0-based index into the request lines; null for whole-entry errors. */
  line: number | null;
}

export interface OpeningSkipped {
  accountId: string;
  accountName: string;
  /** What the user entered, debit positive. */
  provided: Cents;
  /** Ledger balance of the imported open invoices / bills, debit positive. */
  imported: Cents;
}

export interface OpeningConflicts {
  count: number;
  earliestDate: string | null;
  types: string[];
}

/** The engine's dry-run answer: exactly what would post. */
export interface OpeningPreview {
  conversionDate: string;
  /** The journal an earlier post created (re-posting edits it); null when none. */
  journalId: string | null;
  tbMode: boolean;
  lines: OpeningPreviewLine[];
  totalDebit: Cents;
  totalCredit: Cents;
  /** Opening Balance Equity line: positive = credit, negative = debit, 0 = no line. */
  openingBalanceEquity: Cents;
  /** Opening Balance Equity balance after posting (credit positive). */
  expectedObeBalance: Cents;
  skipped: OpeningSkipped[];
  conflicts: OpeningConflicts;
  errors: OpeningPlanError[];
  warnings: string[];
}

export interface OpeningPostResult extends OpeningPreview {
  journalId: string;
  created: boolean;
  previousJournalId: string | null;
}

/** A1 closing-date override sent with a post retry. */
export interface ClosingOverride {
  acknowledge?: boolean;
  password?: string;
}

export interface ExistingOpeningJournal {
  id: string;
  date: string;
  lines: OpeningLineInput[];
}

export interface OpeningBalancesSource {
  dryRun(input: OpeningBalancesInput): Promise<OpeningPreview>;
  post(input: OpeningBalancesInput, override?: ClosingOverride): Promise<OpeningPostResult>;
  closingDate(): Promise<ClosingDateSettings>;
  journal(id: string): Promise<ExistingOpeningJournal>;
}
