/**
 * Readable labels for the engine's permission schema. The engine sends its own names ("Sale invoices", "Profit/loss
 * sheet", or a raw translation key such as `ability.view`); the web names subjects in the app's own vocabulary.
 */

/** By engine subject (stable), in the app's own vocabulary. Unknown subjects use the engine's label. */
const SUBJECT_LABELS: Record<string, string> = {
  Account: 'Chart of accounts',
  ManualJournal: 'Journal entries',
  Budget: 'Budgets',
  Cashflow: 'Banking',
  Item: 'Products and services',
  InventoryAdjustment: 'Inventory adjustments',
  Customer: 'Customers',
  Vendor: 'Vendors',
  SaleEstimate: 'Estimates',
  SaleInvoice: 'Invoices',
  RecurringInvoice: 'Recurring invoices',
  RecurringJournal: 'Recurring journal entries',
  SaleReceipt: 'Sales receipts',
  CreditNote: 'Credit memos',
  PaymentReceive: 'Received payments',
  Bill: 'Bills',
  VendorCredit: 'Vendor credits',
  PaymentMade: 'Bill payments',
  Expense: 'Expenses',
  Report: 'Reports',
  Project: 'Projects',
  Preferences: 'Company settings',
  AuditLog: 'Audit log',
  Attachment: 'Attachments',
  Role: 'Roles',
  Warehouse: 'Warehouse transfers',
};

/** Engine ability labels (translation keys or English text) that read better reworded. */
const ABILITY_LABELS: Record<string, string> = {
  'Ability to transactions locking.': 'Lock transactions',
  'Mutate the system preferences.': 'Change settings',
  'Profit/loss sheet': 'Profit and loss',
  'Due amount to bad debit': 'Write off bad debt',
  'ability.transactions_locking': 'Lock transactions',
  'ability.refund': 'Refund',
  'ability.AR_aging_summary_report': 'A/R aging summary',
  'ability.AP_aging_summary_report': 'A/P aging summary',
  'ability.profit_loss_sheet': 'Profit and loss',
  'ability.cashflow_report': 'Statement of cash flows',
  'ability.export_1099_tax_ids': 'Export 1099 tax IDs',
  'ability.mutate_system_preferences': 'Change settings',
  'ability.journal': 'Journal report',
};

/**
 * The engine usually translates its labels ("Sale invoices", "Balance sheet."); an untranslated key
 * (`ability.sales_by_items`) becomes "Sales by items". Trailing full stops are dropped.
 */
export function humanizeKey(key: string): string {
  const bare = key.startsWith('ability.') ? key.slice('ability.'.length).replace(/_/g, ' ') : key;
  const words = bare.replace(/\s+/g, ' ').replace(/\.$/, '').trim();
  if (!words) return key;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function subjectLabel(subject: string, label?: string | null): string {
  return SUBJECT_LABELS[subject] ?? humanizeKey(label || subject);
}

export function abilityLabel(key: string, label?: string | null): string {
  if (label && ABILITY_LABELS[label]) return ABILITY_LABELS[label];
  return humanizeKey(label || key);
}
