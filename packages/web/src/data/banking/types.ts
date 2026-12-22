/**
 * Banking domain types (C1: bank feed, rules, reconcile). Money is integer cents. See
 * docs/evenbooks/design/c1-bank-feed.md.
 */
import type { Cents } from '@/lib/money';

export type FeedStatus = 'review' | 'categorized' | 'excluded';

export interface FeedAccount {
  id: string;
  name: string;
  /** `bank`, `cash` or `credit-card`. */
  accountType: string;
  /** Balance in the books (normal-signed, cents). */
  booksBalance: Cents;
  /** Last statement balance from an imported file (or a live feed); null when unknown. */
  bankBalance: Cents | null;
  bankBalanceDate: string | null;
  toReview: number;
  lastImportAt: string | null;
}

export type FeedSuggestion =
  | { action: 'add'; ruleName: string | null; accountName: string | null; split: boolean }
  | { action: 'transfer'; ruleName: string | null; accountName: string | null }
  | { action: 'exclude'; ruleName: string | null };

export interface FeedResultLine {
  accountId: string;
  accountName: string | null;
  amount: Cents;
}

export type FeedResult =
  | {
      type: 'posting';
      kind: 'expense' | 'deposit' | 'transfer' | 'service_charge' | 'interest_earned';
      ruleName: string | null;
      lines: FeedResultLine[];
    }
  | {
      type: 'match';
      /** `label` names the document ("Invoice INV-2001"); null for records the engine created itself. */
      matches: { referenceType: string; referenceId: string; label?: string | null }[];
    }
  | { type: 'engine'; referenceType: string | null };

export interface FeedLine {
  id: string;
  date: string;
  description: string;
  payee: string | null;
  referenceNo: string | null;
  /** Positive = Received, negative = Spent. */
  amount: Cents;
  status: FeedStatus;
  suggestion: FeedSuggestion | null;
  result: FeedResult | null;
}

export interface MatchCandidate {
  referenceType: string;
  referenceId: string;
  label: string;
  date: string;
  amount: Cents;
  perfect: boolean;
}

export interface SplitLineInput {
  accountId: string;
  amount: Cents;
  description: string;
  classId: string | null;
  locationId: string | null;
}

export interface AddInput {
  payeeId: string | null;
  memo: string;
  /** One category (not split). */
  accountId?: string;
  classId: string | null;
  locationId: string | null;
  /** Split lines; they must add up to the bank amount. */
  lines?: SplitLineInput[];
}

export type CsvDateFormat = 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'MM/DD/YY' | 'DD/MM/YY';

export interface CsvMapping {
  dateColumn: string;
  descriptionColumn: string;
  amountMode: 'single' | 'debit_credit';
  amountColumn?: string;
  debitColumn?: string;
  creditColumn?: string;
  negate?: boolean;
  dateFormat: CsvDateFormat;
  payeeColumn?: string;
  referenceColumn?: string;
}

export interface ImportInput {
  accountId: string;
  content: string;
  fileName: string;
  csv?: CsvMapping;
}

export interface ImportPreview {
  format: 'ofx' | 'csv';
  columns: string[];
  sample: Record<string, string>[];
  needsMapping: boolean;
  total: number;
  duplicates: number;
  statementBalance: Cents | null;
  rows: { date: string; description: string; amount: Cents; duplicate: boolean }[];
}

export interface ImportResult {
  imported: number;
  duplicates: number;
  autoAdded: number;
  autoExcluded: number;
}

export interface FeedProvider {
  id: string;
  label: string;
  kind: 'file' | 'aggregator';
  enabled: boolean;
  note: string | null;
}

export type RuleField = 'description' | 'payee' | 'amount';
export type RuleComparator = 'contains' | 'not_contains' | 'equals' | 'bigger' | 'smaller';

export interface RuleCondition {
  field: RuleField;
  comparator: RuleComparator;
  value: string;
}

export interface RuleSplit {
  accountId: string;
  /** Percent (split by %), or fixed cents (split by amount; null = the remainder line). */
  percent: number | null;
  amount: Cents | null;
}

export interface BankRule {
  id: string;
  name: string;
  order: number;
  /** null = all bank accounts. */
  accountId: string | null;
  direction: 'in' | 'out';
  conditionsType: 'and' | 'or';
  conditions: RuleCondition[];
  /** Category (or transfer account) when not split. */
  assignAccountId: string | null;
  memo: string;
  action: 'assign' | 'exclude';
  autoAdd: boolean;
  payeeId: string | null;
  classId: string | null;
  locationId: string | null;
  splitMode: 'none' | 'percent' | 'amount';
  splits: RuleSplit[];
}

export type RuleInput = Omit<BankRule, 'id' | 'order'>;

export interface ReconciliationSummary {
  id: string;
  accountId: string;
  status: 'in_progress' | 'reconciled' | 'voided';
  startDate: string;
  endDate: string;
  beginningBalance: Cents;
  endingBalance: Cents | null;
  clearedBalance: Cents;
  difference: Cents;
  reconciledAt: string | null;
  transactionsCount: number;
}

export interface ReconcileMeta {
  accountType: string;
  beginningBalance: Cents;
  suggestedStartDate: string;
  suggestedEndDate: string;
  lastReconciledEndDate: string | null;
  inProgressId: string | null;
  isSupported: boolean;
  unsupportedReason: string | null;
}

export interface ReconcileRowKey {
  referenceType: string;
  referenceId: string;
  index: number;
  /** The ledger row: a voided transaction and its reversal share the other three fields. */
  accountTransactionId: string | null;
}

export interface ReconcileRow extends ReconcileRowKey {
  key: string;
  date: string;
  type: string;
  refNo: string;
  memo: string;
  /** Customer or vendor name from the engine; null when the transaction has none (or several). */
  payee: string | null;
  /** Credit side, cents: money out of a bank account, or a charge on a card. */
  payment: Cents;
  /** Debit side, cents: money into a bank account, or a payment or credit on a card. */
  deposit: Cents;
  checked: boolean;
  /** Came from an accepted bank-feed line (QuickBooks ✓ before ticking). */
  fromFeed: boolean;
}

export interface ReconciliationDetail {
  summary: ReconciliationSummary;
  accountName: string;
  /** `bank`, or `credit-card`, whose balances are the amount owed. */
  accountType: string;
  rows: ReconcileRow[];
  canUndo: boolean;
  isLatest: boolean;
}

export interface ReconcileAdjustmentInput {
  date: string;
  serviceCharge: Cents;
  serviceChargeAccountId: string | null;
  interestEarned: Cents;
  interestAccountId: string | null;
}

export interface ReconcileReport {
  accountName: string;
  accountType: string;
  startDate: string;
  endDate: string;
  status: string;
  beginningBalance: Cents;
  paymentsCleared: { count: number; total: Cents };
  depositsCleared: { count: number; total: Cents };
  clearedBalance: Cents;
  statementEndingBalance: Cents | null;
  difference: Cents | null;
  registerBalance: Cents;
  unclearedAsOf: { count: number; total: Cents };
  unclearedAfter: { count: number; total: Cents };
  details: Record<
    'paymentsCleared' | 'depositsCleared' | 'unclearedAsOf' | 'unclearedAfter',
    { date: string; type: string; refNo: string; memo: string; amount: Cents }[]
  >;
}
