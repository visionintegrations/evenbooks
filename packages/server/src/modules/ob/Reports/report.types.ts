import type { Milli } from './money';

export type ContactKind = 'customer' | 'vendor';
export type Basis = 'accrual' | 'cash';

/** One ledger line, enriched by `LedgerRowsReader`. Amounts in thousandths. */
export interface LedgerRow {
  id: number;
  date: string;
  accountId: number;
  referenceType: string;
  referenceId: number;
  transactionType?: string | null;
  transactionNumber?: string | null;
  referenceNumber?: string | null;
  note?: string | null;
  debit: Milli;
  credit: Milli;
  /** The transaction's contact (see the design note), not only this line's. */
  contactId: number | null;
  contactName: string | null;
  contactKind: ContactKind | null;
  index?: number | null;
  /** Evenbooks M7.2: the line's project tag. */
  projectId?: number | null;
}

export interface AccountInfo {
  id: number;
  name: string;
  code?: string | null;
  accountType: string;
  /** 'debit' | 'credit' */
  normal: string;
  parentAccountId: number | null;
  active?: boolean;
  /** Engine account slug (e.g. 'retained-earnings'). */
  slug?: string | null;
}

export type CellValue = string | number | null;

export interface ReportColumn {
  key: string;
  label: string;
  type: 'text' | 'date' | 'money' | 'number';
}

/** Query of the `transactions` report listing the lines behind a cell. */
export type DrillQuery = Record<
  string,
  string | number | boolean | number[] | string[]
>;

export interface ReportRow {
  id: string;
  rowType: 'section' | 'data' | 'total' | 'grand_total';
  cells: Record<string, CellValue>;
  /** Per column key. */
  drill?: Record<string, DrillQuery>;
  /** Opens the source transaction. */
  link?: { referenceType: string; referenceId: number };
  children?: ReportRow[];
}

export interface ReportResult {
  title: string;
  query: Record<string, unknown>;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals?: Record<string, number>;
  notice?: string;
  /** Set when a line limit cut the report: lines shown and lines found. */
  truncated?: { shown: number; total: number };
}

/** Common period/basis/dimension part of a drill query. */
export interface DrillBase {
  fromDate?: string;
  toDate?: string;
  basis?: Basis;
  dimension?: Record<string, number[]>;
}

export const drillBase = (base: DrillBase): DrillQuery => {
  const out: DrillQuery = {};
  if (base.fromDate) out.fromDate = base.fromDate;
  if (base.toDate) out.toDate = base.toDate;
  if (base.basis) out.basis = base.basis;
  Object.entries(base.dimension ?? {}).forEach(([k, v]) => {
    if (v.length) out[k] = v;
  });
  return out;
};

/** QuickBooks vocabulary for engine transaction types. */
export const TRANSACTION_TYPE_LABELS: Record<string, string> = {
  SaleInvoice: 'Invoice',
  SaleReceipt: 'Sales Receipt',
  PaymentReceive: 'Payment',
  CreditNote: 'Credit Memo',
  RefundCreditNote: 'Refund',
  Bill: 'Bill',
  BillPayment: 'Bill Payment',
  VendorCredit: 'Vendor Credit',
  RefundVendorCredit: 'Vendor Credit Refund',
  Expense: 'Expense',
  ManualJournal: 'Journal Entry',
  Journal: 'Journal Entry',
  InventoryAdjustment: 'Inventory Qty Adjust',
  BankDeposit: 'Deposit',
  CreditCardCredit: 'Credit Card Credit',
  InvoiceWriteOff: 'Bad Debt Write-off',
  CustomerOpeningBalance: 'Customer Opening Balance',
  VendorOpeningBalance: 'Vendor Opening Balance',
  LandedCost: 'Landed Cost',
  WarehouseTransfer: 'Inventory Transfer',
  // Virtual line: a closed fiscal year's net income rolled into Retained Earnings (yearEndRows.ts).
  ObYearEndClose: 'Closed fiscal year',
};

const CASHFLOW_LABELS: Record<string, string> = {
  OwnerContribution: 'Deposit',
  OtherIncome: 'Deposit',
  TransferFromAccount: 'Transfer',
  TransferToAccount: 'Transfer',
  OwnerDrawing: 'Expense',
  OtherExpense: 'Expense',
};

const pascal = (s?: string | null) =>
  (s ?? '')
    .replace(/[_\s-]+(.)?/g, (_, c: string) => (c ? c.toUpperCase() : ''))
    .replace(/^./, (c) => c.toUpperCase());

export const transactionTypeLabel = (
  referenceType: string,
  transactionType?: string | null,
): string => {
  if (referenceType === 'CashflowTransaction') {
    return CASHFLOW_LABELS[pascal(transactionType)] ?? 'Bank Transaction';
  }
  return TRANSACTION_TYPE_LABELS[referenceType] ?? referenceType;
};
