/**
 * Pure logic for the QuickBooks Online import screens (design m1-import-web.md): the ordered steps, permission
 * mapping, plan summaries, the import gate, the issues CSV and the source rule.
 */
import type { Can } from '@/lib/permissions';
import type {
  FieldSpec,
  ImportAbilities,
  ImportStep,
  PreviewColumn,
  QboPlan,
  QboPlanRow,
  QboResource,
  ResourceAbility,
  RowIssue,
} from './types';
import { rowErrorText } from './messages';

const CONTACT_FIELDS: FieldSpec[] = [
  { field: 'name', label: 'Display name', required: true },
  { field: 'company', label: 'Company' },
  { field: 'firstName', label: 'First name' },
  { field: 'lastName', label: 'Last name' },
  { field: 'email', label: 'Email' },
  { field: 'phone', label: 'Phone' },
  { field: 'mobile', label: 'Mobile' },
  { field: 'website', label: 'Website' },
  { field: 'street', label: 'Billing street' },
  { field: 'city', label: 'City' },
  { field: 'state', label: 'State' },
  { field: 'zip', label: 'ZIP' },
  { field: 'country', label: 'Country' },
  { field: 'terms', label: 'Terms' },
  { field: 'notes', label: 'Notes' },
  { field: 'currency', label: 'Currency' },
  { field: 'openingBalance', label: 'Open balance' },
];

const CONTACT_PREVIEW = [
  { label: 'Company', keys: ['companyName'] },
  { label: 'Email', keys: ['email'] },
  { label: 'Phone', keys: ['workPhone', 'personalPhone'] },
];

const openItemFields = (contactField: 'customer' | 'vendor', contactLabel: string): FieldSpec[] => [
  { field: 'date', label: 'Date', required: true },
  { field: 'txnType', label: 'Transaction type' },
  { field: 'num', label: 'No.' },
  { field: contactField, label: contactLabel, required: true, fromGroupRows: true },
  { field: 'dueDate', label: 'Due date' },
  ...(contactField === 'customer' ? [{ field: 'terms', label: 'Terms' }] : []),
  { field: 'memo', label: 'Memo' },
  { field: 'amount', label: 'Amount' },
  { field: 'openBalance', label: 'Open balance', required: true },
];

const openItemPreview = (contactLabel: string) => [
  { label: contactLabel, keys: ['contactName'] },
  { label: 'Date', keys: ['date'] },
  { label: 'Due date', keys: ['dueDate'] },
  { label: 'Amount', keys: ['amountCents'], money: true },
  { label: 'Open balance', keys: ['openCents'], money: true },
];

/** The import order shown on the hub. Order is advice: the engine reports missing parents as row errors. */
export const IMPORT_STEPS: ImportStep[] = [
  {
    resource: 'accounts',
    order: 1,
    title: 'Chart of accounts',
    noun: 'accounts',
    exportHint: 'Account List',
    subject: 'Account',
    needsJournal: false,
    conversionDateRequired: false,
    fields: [
      { field: 'name', label: 'Account name', required: true },
      { field: 'type', label: 'Account type', required: true },
      { field: 'detailType', label: 'Detail type' },
      { field: 'description', label: 'Description' },
      { field: 'code', label: 'Account number' },
    ],
    preview: [
      { label: 'Type', keys: ['accountType'] },
      { label: 'Detail type', keys: ['detailType'] },
      { label: 'Number', keys: ['code'] },
    ],
  },
  {
    resource: 'customers',
    order: 2,
    title: 'Customers',
    noun: 'customers',
    exportHint: 'Customer Contact List',
    subject: 'Customer',
    needsJournal: false,
    conversionDateRequired: false,
    fields: CONTACT_FIELDS,
    preview: CONTACT_PREVIEW,
  },
  {
    resource: 'vendors',
    order: 3,
    title: 'Vendors',
    noun: 'vendors',
    exportHint: 'Vendor Contact List',
    subject: 'Vendor',
    needsJournal: false,
    conversionDateRequired: false,
    fields: CONTACT_FIELDS,
    preview: CONTACT_PREVIEW,
  },
  {
    resource: 'items',
    order: 4,
    title: 'Products and services',
    noun: 'products and services',
    exportHint: 'Product/Service List',
    subject: 'Item',
    needsJournal: false,
    conversionDateRequired: false,
    fields: [
      { field: 'name', label: 'Name', required: true },
      { field: 'type', label: 'Type' },
      { field: 'sku', label: 'SKU' },
      { field: 'salesDescription', label: 'Sales description' },
      { field: 'price', label: 'Sales price' },
      { field: 'incomeAccount', label: 'Income account' },
      { field: 'purchaseDescription', label: 'Purchase description' },
      { field: 'cost', label: 'Cost' },
      { field: 'expenseAccount', label: 'Expense account' },
      { field: 'inventoryAccount', label: 'Inventory asset account' },
      { field: 'qtyOnHand', label: 'Quantity on hand' },
    ],
    preview: [
      { label: 'Type', keys: ['type'] },
      { label: 'SKU', keys: ['code'] },
      { label: 'Income account', keys: ['incomeAccount'] },
      { label: 'Expense account', keys: ['expenseAccount'] },
    ],
  },
  {
    resource: 'invoices',
    order: 5,
    title: 'Open invoices',
    noun: 'invoices',
    exportHint: 'Open Invoices report',
    subject: 'SaleInvoice',
    needsJournal: true,
    conversionDateRequired: true,
    fields: openItemFields('customer', 'Customer'),
    preview: openItemPreview('Customer'),
  },
  {
    resource: 'bills',
    order: 6,
    title: 'Unpaid bills',
    noun: 'bills',
    exportHint: 'Unpaid Bills report',
    subject: 'Bill',
    needsJournal: true,
    conversionDateRequired: true,
    fields: openItemFields('vendor', 'Vendor'),
    preview: openItemPreview('Vendor'),
  },
];

const TXN_PREVIEW = [
  { label: 'Date', keys: ['date'] },
  { label: 'Name', keys: ['name'] },
  { label: 'Lines', keys: ['lines'] },
  { label: 'Total', keys: ['totalCents'], money: true },
];

/** G38 slice 3: payments and credits also show what they leave unapplied or apply. */
/** G38 slice 4: foreign-currency payments show their currency, the rate used and where it came from. */
export const RATE_SOURCE_LABELS: Record<string, string> = {
  file: 'From file',
  resolved: 'Stored rate',
  kept: 'Kept from import',
  home: 'Home currency',
};
const PAYMENT_PREVIEW: PreviewColumn[] = [
  ...TXN_PREVIEW,
  { label: 'Unapplied', keys: ['unappliedCents'], money: true },
  { label: 'Currency', keys: ['currencyCode'], foreignOnly: true },
  { label: 'Exchange rate', keys: ['exchangeRate'], foreignOnly: true },
  { label: 'Rate from', keys: ['rateSource'], labels: RATE_SOURCE_LABELS, foreignOnly: true },
  { label: 'Home total', keys: ['homeTotalCents'], money: true, foreignOnly: true },
];
const CREDIT_PREVIEW = [...TXN_PREVIEW, { label: 'Applied', keys: ['appliedCents'], money: true }];

const salesTxnFields = (
  numberLabel: string,
  extra: FieldSpec[] = [],
  discountLabel = 'Discount',
  apply: FieldSpec[] = [],
): FieldSpec[] => [
  { field: 'num', label: numberLabel, required: true },
  { field: 'customer', label: 'Customer', required: true },
  { field: 'date', label: 'Date', required: true },
  ...extra,
  { field: 'memo', label: 'Memo' },
  { field: 'item', label: 'Product/Service', required: true },
  { field: 'description', label: 'Description' },
  { field: 'qty', label: 'Qty' },
  { field: 'rate', label: 'Rate' },
  { field: 'amount', label: 'Amount' },
  { field: 'taxRate', label: 'Tax code' },
  { field: 'tax', label: 'Tax amount (not imported)' },
  { field: 'discount', label: discountLabel },
  { field: 'class', label: 'Class' },
  { field: 'location', label: 'Location' },
  ...apply,
];

const paymentFields = (
  contact: FieldSpec,
  account: FieldSpec,
  doc: FieldSpec,
  extra: FieldSpec[] = [],
): FieldSpec[] => [
  { field: 'num', label: 'Payment no.' },
  { field: 'date', label: 'Payment date', required: true },
  contact,
  account,
  ...extra,
  { field: 'memo', label: 'Memo' },
  doc,
  { field: 'amount', label: 'Amount applied', required: true },
  // G38 slice 3: a total above the applied lines is kept unapplied.
  { field: 'total', label: 'Total amount' },
  // G38 slice 4: in the contact's currency; the rate defaults to the stored rate for the date.
  { field: 'currency', label: 'Currency' },
  { field: 'exchangeRate', label: 'Exchange rate' },
];

const txnStep = (
  order: number,
  resource: QboResource,
  title: string,
  noun: string,
  exportHint: string,
  subject: string,
  fields: FieldSpec[],
  preview = TXN_PREVIEW,
): ImportStep => ({
  resource,
  order,
  title,
  noun,
  exportHint,
  subject,
  needsJournal: false,
  conversionDateRequired: false,
  transactions: true,
  fields,
  preview,
});

/**
 * G38 (design m8-g38-import.md): transactions, after lists and open items. One file row per line; rows with
 * the same number are one transaction. Each step needs its own type's permissions.
 */
export const TRANSACTION_STEPS: ImportStep[] = [
  txnStep(1, 'journal-entries', 'Journal entries', 'journal entries', 'Journal report', 'ManualJournal', [
    // Slice 2: optional; entries without a number are grouped by date until they balance.
    { field: 'num', label: 'Journal no.' },
    { field: 'date', label: 'Date', required: true },
    { field: 'account', label: 'Account', required: true },
    { field: 'debit', label: 'Debit' },
    { field: 'credit', label: 'Credit' },
    { field: 'description', label: 'Description' },
    { field: 'name', label: 'Name' },
    { field: 'memo', label: 'Memo' },
    { field: 'txnType', label: 'Transaction type' },
    { field: 'class', label: 'Class' },
    { field: 'location', label: 'Location' },
  ]),
  txnStep(2, 'expenses', 'Expenses', 'expenses', 'Transaction List by Date (expenses)', 'Expense', [
    { field: 'num', label: 'Ref no.' },
    { field: 'date', label: 'Payment date', required: true },
    { field: 'paymentAccount', label: 'Payment account', required: true },
    { field: 'payee', label: 'Payee' },
    { field: 'account', label: 'Expense account', required: true },
    { field: 'amount', label: 'Amount', required: true },
    { field: 'description', label: 'Description' },
    { field: 'memo', label: 'Memo' },
    { field: 'class', label: 'Class' },
    { field: 'location', label: 'Location' },
  ]),
  txnStep(
    3,
    'estimates',
    'Estimates',
    'estimates',
    'Estimates by Customer',
    'SaleEstimate',
    salesTxnFields('Estimate no.', [{ field: 'expirationDate', label: 'Expiration date' }]),
  ),
  txnStep(
    4,
    'sales-receipts',
    'Sales receipts',
    'sales receipts',
    'Transaction List by Date (sales receipts)',
    'SaleReceipt',
    salesTxnFields('Sales receipt no.', [{ field: 'depositAccount', label: 'Deposit to', required: true }]),
  ),
  txnStep(
    5,
    'credit-memos',
    'Credit memos',
    'credit memos',
    'Transaction List by Date (credit memos)',
    'CreditNote',
    salesTxnFields('Credit memo no.', [], 'Discount', [
      { field: 'applyDoc', label: 'Apply to invoice' },
      { field: 'applyAmount', label: 'Amount applied' },
    ]),
    CREDIT_PREVIEW,
  ),
  txnStep(
    6,
    'payments-received',
    'Payments received',
    'payments',
    'Transaction List by Date (payments)',
    'PaymentReceive',
    paymentFields(
      { field: 'customer', label: 'Customer', required: true },
      { field: 'depositAccount', label: 'Deposit to', required: true },
      { field: 'doc', label: 'Invoice no.' },
      [{ field: 'refNo', label: 'Ref no.' }],
    ),
    PAYMENT_PREVIEW,
  ),
  txnStep(
    7,
    'bill-payments',
    'Bill payments',
    'bill payments',
    'Transaction List by Date (bill payments)',
    'PaymentMade',
    paymentFields(
      { field: 'vendor', label: 'Vendor', required: true },
      { field: 'paymentAccount', label: 'Payment account', required: true },
      { field: 'doc', label: 'Bill no.' },
    ),
    PAYMENT_PREVIEW,
  ),
  txnStep(
    8,
    'vendor-credits',
    'Vendor credits',
    'vendor credits',
    'Transaction List by Date (vendor credits)',
    'VendorCredit',
    [
      { field: 'num', label: 'Vendor credit no.', required: true },
      { field: 'vendor', label: 'Vendor', required: true },
      { field: 'date', label: 'Date', required: true },
      { field: 'refNo', label: 'Ref no.' },
      { field: 'memo', label: 'Memo' },
      ...salesTxnFields('', [], 'Discount', [
        { field: 'applyDoc', label: 'Apply to bill' },
        { field: 'applyAmount', label: 'Amount applied' },
      ]).slice(4),
    ],
    CREDIT_PREVIEW,
  ),
];

const listStep = (
  order: number,
  resource: QboResource,
  title: string,
  noun: string,
  exportHint: string,
  subject: string,
  fields: FieldSpec[],
  preview: PreviewColumn[],
): ImportStep => ({
  resource,
  order,
  title,
  noun,
  exportHint,
  subject,
  needsJournal: false,
  conversionDateRequired: false,
  plainList: true,
  fields,
  preview,
});

/** G38 slice 2: more lists, matched on their name (categories) or code (tax rates); nothing posts. */
export const MORE_LIST_STEPS: ImportStep[] = [
  listStep(
    1,
    'item-categories',
    'Product categories',
    'product categories',
    'Product categories list',
    'Item',
    [
      { field: 'name', label: 'Category', required: true },
      { field: 'description', label: 'Description' },
    ],
    [{ label: 'Description', keys: ['description'] }],
  ),
  listStep(
    2,
    'tax-rates',
    'Sales tax rates',
    'tax rates',
    'Sales tax rates list',
    'TaxRate',
    [
      { field: 'name', label: 'Tax rate name', required: true },
      { field: 'code', label: 'Code' },
      { field: 'rate', label: 'Rate (%)', required: true },
      { field: 'description', label: 'Description' },
    ],
    [
      { label: 'Code', keys: ['code'] },
      { label: 'Rate (%)', keys: ['rate'] },
    ],
  ),
];

const ALL_STEPS = [...IMPORT_STEPS, ...MORE_LIST_STEPS, ...TRANSACTION_STEPS];

export const OPENING_BALANCES_PATH = '/migration/opening-balances';

export function stepFor(resource: QboResource): ImportStep {
  return ALL_STEPS.find((s) => s.resource === resource)!;
}

const createAndEdit = (can: Can, subject: string) => can(subject, 'Create') && can(subject, 'Edit');

/** Maps the role onto each step: View to check a file; Create + Edit (and journal rights for open items) to import. */
export function importAbilities(can: Can): ImportAbilities {
  const journal = createAndEdit(can, 'ManualJournal');
  const out = { openingBalances: journal } as ImportAbilities;
  for (const step of ALL_STEPS) {
    const check = can(step.subject, 'View');
    const ability: ResourceAbility = {
      check,
      commit: check && createAndEdit(can, step.subject) && (!step.needsJournal || journal),
    };
    out[step.resource] = ability;
  }
  return out;
}

/** Why a step's card is disabled (no View), or why Import is hidden (no commit rights); null when allowed. */
export function abilityReason(
  step: ImportStep,
  ability: ResourceAbility,
  what: 'check' | 'commit',
): string | null {
  if (!ability.check) return `Your role can't view ${step.noun}.`;
  if (what === 'check' || ability.commit) return null;
  return step.needsJournal
    ? `Your role can't add ${step.noun} or journal entries, so you can check this file but not import it.`
    : `Your role can't add ${step.noun}, so you can check this file but not import it.`;
}

export interface PlanSummary {
  found: number;
  ready: number;
  errors: number;
  warnings: number;
  create: number;
  update: number;
  match: number;
}

export function summarise(plan: QboPlan): PlanSummary {
  const ok = plan.rows.filter((r) => !r.errors.length);
  return {
    found: plan.totalRows,
    ready: plan.validRows,
    errors: plan.errorRows,
    warnings: plan.rows.filter((r) => r.warnings.length).length,
    create: ok.filter((r) => r.action === 'create').length,
    update: ok.filter((r) => r.action === 'update').length,
    match: ok.filter((r) => r.action === 'match').length,
  };
}

/** Required fields the file has no column for (the engine refuses those files; this guards the UI too). */
export function missingColumns(plan: QboPlan): FieldSpec[] {
  return stepFor(plan.resource).fields.filter(
    (f) => f.required && !f.fromGroupRows && !plan.columns[f.field],
  );
}

/** Import is allowed when some row is ready, no required column is missing, and errors are absent or skipped. */
export function canCommit(plan: QboPlan, skipInvalid: boolean): boolean {
  if (plan.validRows <= 0 || missingColumns(plan).length) return false;
  return plan.errorRows === 0 || skipInvalid;
}

/** Our label for a canonical field, for "Column: problem" messages. */
export const fieldLabeller = (step?: ImportStep) => (field: string) =>
  step?.fields.find((f) => f.field === field)?.label;

export function rowIssues(row: QboPlanRow, step?: ImportStep): RowIssue[] {
  const label = fieldLabeller(step);
  return [
    ...row.errors.map((e) => ({ kind: 'error' as const, text: rowErrorText(e, label) })),
    ...row.warnings.map((w) => ({ kind: 'warning' as const, text: w })),
  ];
}

/** One CSV cell: quoted when needed, and a leading = + - @ is defused so spreadsheets don't run it. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Every error and warning in the plan, one per line, for "Download issues (CSV)". */
export function issuesCsv(plan: QboPlan): string {
  const label = fieldLabeller(stepFor(plan.resource));
  const lines = [['Row', 'Key', 'Severity', 'Code', 'Column', 'Issue'].join(',')];
  for (const r of plan.rows) {
    for (const e of r.errors) {
      const column = e.field ? (label(e.field) ?? e.field) : '';
      lines.push(
        [r.row, r.key, 'Error', e.code, column, rowErrorText({ ...e, field: undefined })]
          .map(csvCell)
          .join(','),
      );
    }
    for (const w of r.warnings) {
      lines.push([r.row, r.key, 'Warning', '', '', w].map(csvCell).join(','));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

const SOURCE_RULE = /^qbo(-[a-z0-9._-]{1,96})?$/;

/** Same rule as the engine (trimmed, lower-cased); null when valid or empty (the engine defaults to qbo-csv). */
export function validateSource(source: string): string | null {
  const s = source.trim().toLowerCase();
  if (!s || SOURCE_RULE.test(s)) return null;
  return 'The import source must be "qbo" or start with "qbo-" (letters, numbers, dots, dashes, underscores).';
}

/** The step after this one: the next data type, then opening balances. */
export function nextStep(resource: QboResource): { label: string; to: string; resource?: QboResource } {
  const l = MORE_LIST_STEPS.findIndex((s) => s.resource === resource);
  if (l >= 0) {
    const nextList = MORE_LIST_STEPS[l + 1];
    return nextList
      ? { label: nextList.title, to: `/migration/${nextList.resource}`, resource: nextList.resource }
      : { label: 'Import data', to: '/migration' };
  }
  const t = TRANSACTION_STEPS.findIndex((s) => s.resource === resource);
  if (t >= 0) {
    const nextTxn = TRANSACTION_STEPS[t + 1];
    return nextTxn
      ? { label: nextTxn.title, to: `/migration/${nextTxn.resource}`, resource: nextTxn.resource }
      : { label: 'Import data', to: '/migration' };
  }
  const i = IMPORT_STEPS.findIndex((s) => s.resource === resource);
  const next = IMPORT_STEPS[i + 1];
  if (next) return { label: next.title, to: `/migration/${next.resource}`, resource: next.resource };
  return { label: 'Opening balances', to: OPENING_BALANCES_PATH };
}

/** Query keys to refresh after an import, so lists show the new records. */
export function invalidatedKeys(resource: QboResource): string[][] {
  switch (resource) {
    case 'accounts':
      return [['accounts'], ['bank-accounts'], ['deposit-accounts']];
    case 'customers':
      return [['customers'], ['payment-terms'], ['list-totals']];
    case 'vendors':
      return [['vendors'], ['payment-terms'], ['list-totals']];
    case 'items':
      return [['items'], ['products'], ['purchase-products']];
    case 'invoices':
      return [['invoices'], ['customers'], ['payment-terms'], ['dashboard'], ['reports']];
    case 'bills':
      return [['bills'], ['vendors'], ['dashboard'], ['reports']];
    case 'journal-entries':
      return [['journals'], ['accounts'], ['dashboard'], ['reports']];
    case 'expenses':
      return [['expenses'], ['accounts'], ['dashboard'], ['reports']];
    case 'estimates':
      return [['estimates'], ['customers']];
    case 'sales-receipts':
      return [['sales-forms'], ['accounts'], ['customers'], ['dashboard'], ['reports']];
    case 'credit-memos':
      return [['sales-forms'], ['customers'], ['dashboard'], ['reports']];
    case 'payments-received':
      return [['payments'], ['invoices'], ['customers'], ['accounts'], ['dashboard'], ['reports']];
    case 'bill-payments':
      return [['bill-payments'], ['bills'], ['vendors'], ['accounts'], ['dashboard'], ['reports']];
    case 'vendor-credits':
      return [['vendor-credits'], ['vendors'], ['dashboard'], ['reports']];
    case 'item-categories':
      return [['items'], ['products']];
    case 'tax-rates':
      return [['tax-rates'], ['sales-tax']];
  }
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface UploadDraft {
  file: File | null;
  conversionDate: string;
  source: string;
}

/** Problems that stop "Check file", in our words. */
export function uploadProblems(step: ImportStep, d: UploadDraft): string[] {
  const out: string[] = [];
  if (!d.file) out.push('Choose a file to upload.');
  else if (d.file.size > MAX_UPLOAD_BYTES)
    out.push('This file is larger than 10 MB. Split it into smaller files.');
  else if (!/\.(csv|xlsx|xls)$/i.test(d.file.name)) out.push('Upload a .csv, .xlsx or .xls file.');
  if (step.conversionDateRequired && !d.conversionDate) {
    out.push('Enter the conversion date: open items are dated on or before it.');
  }
  const source = validateSource(d.source);
  if (source) out.push(source);
  return out;
}
