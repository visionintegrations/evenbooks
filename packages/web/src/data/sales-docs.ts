/**
 * Estimates, delayed charges/credits and statements (design/m3-estimates-delayed-statements.md).
 *
 * A seam of its own beside `ds()`: these screens need the B2/B3 engine modules, which the sample data does not
 * model. `sds()` returns the engine source for signed-in sessions; in sample sessions the modules report as not
 * installed, so the menus hide them, and any call fails with a clear message.
 */
import { getSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import type { Cents } from '@/lib/money';
import type { InvoiceLineInput } from './types';
import { engineSalesDocs } from './engine/sales-docs';

/** Which B2/B3 modules the engine has (404 on the probe = not installed). */
export interface SalesDocModules {
  estimates: boolean;
  delayed: boolean;
  statements: boolean;
}

export type EstimateStatus = 'pending' | 'accepted' | 'rejected' | 'closed' | 'converted';

export interface EstimateSummary {
  id: string;
  estimateNo: string;
  customerId: string;
  customerName: string;
  estimateDate: string;
  expirationDate: string;
  total: Cents;
  status: EstimateStatus;
  partiallyInvoiced: boolean;
}

export interface EstimateDetail {
  id: string;
  estimateNo: string;
  customerId: string;
  estimateDate: string;
  expirationDate: string;
  reference: string;
  /** Message displayed on estimate (engine `note`). */
  message: string;
  /** Internal memo (Evenbooks `ob_estimate_memos`; never on the PDF or the public page). */
  memo: string;
  discount: { kind: 'percent' | 'value'; value: number } | null;
  lines: (InvoiceLineInput & { amount: Cents })[];
  subtotal: Cents;
  total: Cents;
  /** M8-FX slice 3: the stored rate as text ('' when none). */
  exchangeRate?: string;
}

export interface EstimateInput {
  customerId: string;
  estimateDate: string;
  expirationDate: string;
  /** Blank lets the engine auto-number. */
  estimateNo: string;
  message: string;
  memo: string;
  discount: { kind: 'percent' | 'value'; value: number } | null;
  lines: InvoiceLineInput[];
  /** M8-FX slice 3: home units per 1 foreign unit (decimal string); only on a foreign document. */
  exchangeRate?: string;
}

export interface EstimateProgressLine {
  index: number;
  itemId: string | null;
  description: string;
  amount: Cents;
  invoicedToDate: Cents;
  remaining: Cents;
}

export interface EstimateLinkedInvoice {
  invoiceId: string;
  invoiceNo: string;
  invoiceDate: string | null;
  amount: Cents;
  kind: string;
}

export interface EstimateProgress {
  estimateId: string;
  estimateNo: string;
  customerId: string;
  status: EstimateStatus;
  isClosed: boolean;
  partiallyInvoiced: boolean;
  acceptedBy: string | null;
  acceptedAt: string | null;
  declinedBy: string | null;
  respondedVia: string | null;
  total: Cents;
  invoicedAmount: Cents;
  remainingAmount: Cents;
  lines: EstimateProgressLine[];
  invoices: EstimateLinkedInvoice[];
}

export interface StatusUpdate {
  status: Exclude<EstimateStatus, 'converted'>;
  acceptedBy?: string;
  acceptedDate?: string;
}

export interface AcceptanceLink {
  url: string;
  expiresAt: string | null;
}

export type ProgressBody =
  | { mode: 'remaining' }
  | { mode: 'percentage'; percentage: number }
  | { mode: 'lines'; lines: { estimateEntryIndex: number; amount: Cents }[] };

export interface ProgressInvoiceInput {
  body: ProgressBody;
  invoiceDate: string;
  dueDate: string;
  invoiceNo: string;
}

export interface SourceEstimate {
  estimateId: string;
  estimateNo: string;
}

export type DelayedType = 'charge' | 'credit';

export interface DelayedLineInput {
  productId: string;
  description: string;
  qty: number;
  rate: number;
}

export interface DelayedTxn {
  id: string;
  type: DelayedType;
  customerId: string;
  date: string;
  number: string;
  memo: string;
  total: Cents;
  status: 'open' | 'closed';
  invoiceId: string | null;
  lines: (DelayedLineInput & { amount: Cents })[];
}

export interface DelayedInput {
  type: DelayedType;
  customerId: string;
  date: string;
  number: string;
  memo: string;
  lines: DelayedLineInput[];
}

export type StatementType = 'balance_forward' | 'open_item' | 'transaction';
export type BalanceStatus = 'all' | 'open' | 'overdue';

export interface StatementParams {
  statementType: StatementType;
  statementDate: string;
  startDate?: string;
  endDate?: string;
}

export interface StatementRecipient {
  customerId: string;
  name: string;
  email: string;
  balance: Cents;
  overdue: boolean;
}

export interface StatementRecord {
  id: string;
  customerId: string;
  customerName: string;
  statementType: StatementType;
  statementDate: string;
  startDate: string | null;
  endDate: string | null;
  endingBalance: Cents;
}

export interface StatementPreview {
  customerName: string;
  openingBalance: Cents | null;
  endingBalance: Cents;
  lines: { date: string; type: string; number: string; amount: Cents; balance: Cents }[];
  openItems: { date: string; type: string; number: string; dueDate: string | null; openBalance: Cents }[];
}

export interface SavedEstimate {
  id: string;
  estimateNo: string;
  /** Set when the estimate saved but its memo did not: the reason. */
  memoError?: string;
}

export interface SalesDocsSource {
  modules(): Promise<SalesDocModules>;
  estimates(): Promise<EstimateSummary[]>;
  estimate(id: string): Promise<EstimateDetail>;
  /**
   * Saves the estimate, then its internal memo. A memo failure does not reject (the estimate is already saved, so
   * retrying would duplicate it): it comes back as `memoError`.
   */
  saveEstimate(id: string | null, input: EstimateInput): Promise<SavedEstimate>;
  deleteEstimate(id: string): Promise<void>;
  estimateProgress(id: string): Promise<EstimateProgress>;
  updateEstimateStatus(id: string, update: StatusUpdate): Promise<EstimateProgress>;
  acceptanceLink(id: string): Promise<AcceptanceLink | null>;
  createAcceptanceLink(id: string, expiryDate?: string): Promise<AcceptanceLink>;
  revokeAcceptanceLink(id: string): Promise<void>;
  createProgressInvoice(id: string, input: ProgressInvoiceInput): Promise<{ invoiceId: string }>;
  sourceEstimate(invoiceId: string): Promise<SourceEstimate | null>;
  delayedTxns(opts: {
    customerId?: string;
    status?: 'open' | 'closed';
    invoiceId?: string;
  }): Promise<DelayedTxn[]>;
  delayedTxn(id: string): Promise<DelayedTxn>;
  saveDelayed(id: string | null, input: DelayedInput): Promise<{ id: string }>;
  deleteDelayed(id: string): Promise<void>;
  statementRecipients(params: StatementParams, status: BalanceStatus): Promise<StatementRecipient[]>;
  statementPreview(customerId: string, params: StatementParams): Promise<StatementPreview>;
  statementPdf(customerId: string, params: StatementParams): Promise<Blob>;
  saveStatements(params: StatementParams, customerIds: string[]): Promise<StatementRecord[]>;
  statements(customerId: string): Promise<StatementRecord[]>;
  savedStatementPdf(id: string): Promise<Blob>;
}

const unavailable = () =>
  Promise.reject(
    new ApiError('Sign in to a company to use this screen; sample data does not include it.', 404),
  );

/** Sample sessions: every module reports as not installed. */
const sampleSalesDocs: SalesDocsSource = new Proxy({} as SalesDocsSource, {
  get: (_t, prop) =>
    prop === 'modules'
      ? () => Promise.resolve({ estimates: false, delayed: false, statements: false })
      : unavailable,
});

export function sds(): SalesDocsSource {
  return getSession()?.mode === 'api' ? engineSalesDocs : sampleSalesDocs;
}
