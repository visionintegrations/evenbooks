/**
 * List export (G21, design/m8-p9-small-items.md section 3): which lists can be exported, the role check per list
 * and the download file name. The engine builds the file (`GET /api/export?resource=`).
 */
import type { ExportFormat } from '@/data/lists/types';
import { listsDs } from '@/data/lists/source';
import type { Can } from '@/lib/permissions';
import { todayIso } from '@/lib/dates';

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
    resource: 'payments-received',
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

export const exportTarget = (resource: string): ExportTarget => {
  const t = [...EXPORT_LISTS, ...EXPORT_TRANSACTIONS].find((x) => x.resource === resource);
  if (!t) throw new Error(`Unknown export resource ${resource}`);
  return t;
};

export const canExport = (can: Can, t: ExportTarget) => can(t.subject, 'View');

export const exportFileName = (t: ExportTarget, format: ExportFormat, now: Date = new Date()) =>
  `${t.file}-${todayIso(now)}.${format}`;

/** Asks the engine for the file and saves it. */
export async function downloadExport(t: ExportTarget, format: ExportFormat): Promise<void> {
  const blob = await listsDs().exportList(t.resource, format);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = exportFileName(t, format);
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
