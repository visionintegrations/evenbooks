/**
 * Lists and transaction types on the Export data page (G21). No imports, so e2e specs can use it too.
 * `resource` goes to `GET /api/export?resource=`; the engine singularizes it and maps it to a model name
 * (`payment-received` -> `PaymentReceived`), see export-engine-names.test.ts.
 */
export interface ExportTarget {
  /** Engine resource name. */
  resource: string;
  /** What the user sees. */
  label: string;
  /** Role ability subject that must allow `View`. */
  subject: string;
  /** File name stem. */
  file: string;
}

export const EXPORT_LISTS: ExportTarget[] = [
  { resource: 'customers', label: 'Customers', subject: 'Customer', file: 'customers' },
  { resource: 'vendors', label: 'Vendors', subject: 'Vendor', file: 'vendors' },
  { resource: 'items', label: 'Products and services', subject: 'Item', file: 'products-and-services' },
  { resource: 'accounts', label: 'Chart of accounts', subject: 'Account', file: 'chart-of-accounts' },
];

export const EXPORT_TRANSACTIONS: ExportTarget[] = [
  { resource: 'sale-invoices', label: 'Invoices', subject: 'SaleInvoice', file: 'invoices' },
  { resource: 'sale-receipts', label: 'Sales receipts', subject: 'SaleReceipt', file: 'sales-receipts' },
  {
    resource: 'payment-received',
    label: 'Payments received',
    subject: 'PaymentReceive',
    file: 'payments-received',
  },
  { resource: 'sale-estimates', label: 'Estimates', subject: 'SaleEstimate', file: 'estimates' },
  { resource: 'credit-notes', label: 'Credit memos', subject: 'CreditNote', file: 'credit-memos' },
  { resource: 'bills', label: 'Bills', subject: 'Bill', file: 'bills' },
  { resource: 'bill-payments', label: 'Bill payments', subject: 'PaymentMade', file: 'bill-payments' },
  { resource: 'expenses', label: 'Expenses', subject: 'Expense', file: 'expenses' },
  { resource: 'vendor-credits', label: 'Vendor credits', subject: 'VendorCredit', file: 'vendor-credits' },
  {
    resource: 'manual-journals',
    label: 'Journal entries',
    subject: 'ManualJournal',
    file: 'journal-entries',
  },
];
