/**
 * Domain types the screens use. Both data sources (sample fixtures and the engine) return these shapes, so a
 * screen never sees the wire format. Money is integer cents; dates are `YYYY-MM-DD`.
 */
import type { ColumnFilter } from '@/lib/column-filters';
import type { Cents } from '@/lib/money';
import type { Mills } from '@/lib/rate';
import type { PaymentTerm } from '@/lib/terms';
import type { AttachmentFile } from './attachment-wire';
import type { RealizedGainLoss } from '@/lib/fx';

export type { PaymentTerm };

export interface Address {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
}

export interface Customer {
  id: string;
  displayName: string;
  company?: string;
  email?: string;
  phone?: string;
  /** Multi-line billing address for display and the invoice form. */
  billingAddress: string;
  /** Default terms id (A4); undefined = company default. */
  termId?: string;
  customerType?: string;
  openBalance: Cents;
  overdueBalance: Cents;
  estimates: number;
  unbilled: number;
  recentlyPaid: number;
  active: boolean;
  currency: string;
}

/** Full customer record for the detail page and the customer form. */
export interface CustomerDetail extends Customer {
  salutation?: string;
  firstName?: string;
  lastName?: string;
  mobile?: string;
  website?: string;
  note?: string;
  contactType: 'business' | 'individual';
  billing: Address;
  shipping: Address;
  /** A4 profile; null when not installed or unavailable (see `profileStatus`). */
  profile: CustomerProfile | null;
  /** `unavailable` = A4 is installed but answered with a server error: show a notice, never write the profile. */
  profileStatus: 'ok' | 'not-installed' | 'unavailable';
}

export const TAX_EXEMPT_REASONS = [
  ['federal_government', 'Federal government'],
  ['state_government', 'State government'],
  ['local_government', 'Local government'],
  ['tribal_government', 'Tribal government'],
  ['charitable_organization', 'Charitable organization'],
  ['religious_organization', 'Religious organization'],
  ['educational_organization', 'Educational organization'],
  ['hospital', 'Hospital'],
  ['resale', 'Resale'],
  ['direct_pay_permit', 'Direct pay permit'],
  ['multiple_points_of_use', 'Multiple points of use'],
  ['direct_mail', 'Direct mail'],
  ['agricultural_production', 'Agricultural production'],
  ['industrial_production', 'Industrial production'],
  ['foreign_diplomat', 'Foreign diplomat'],
  ['other', 'Other'],
] as const;
export type TaxExemptReason = (typeof TAX_EXEMPT_REASONS)[number][0];

export interface CustomerProfile {
  termId: string | null;
  parentId: string | null;
  billWithParent: boolean;
  taxExempt: boolean;
  taxExemptReason: string | null;
  taxExemptionDetails: string | null;
  creditLimit: Cents | null;
  depth: number;
  subCustomerIds: string[];
  openBalanceWithSubCustomers: Cents;
  availableCredit: Cents | null;
}

export interface CustomerInput {
  salutation: string;
  firstName: string;
  lastName: string;
  company: string;
  displayName: string;
  email: string;
  phone: string;
  mobile: string;
  website: string;
  note: string;
  contactType: 'business' | 'individual';
  currency: string;
  billing: Address;
  shipping: Address;
  /** Create only. */
  openingBalance: Cents | null;
  openingBalanceAt: string;
  active: boolean;
  /** A4 profile fields; ignored when the engine has no A4. */
  profile: {
    termId: string | null;
    parentId: string | null;
    billWithParent: boolean;
    taxExempt: boolean;
    taxExemptReason: string | null;
    taxExemptionDetails: string | null;
    creditLimit: Cents | null;
  };
}

export interface Product {
  id: string;
  name: string;
  sku: string;
  description: string;
  /** Integer cents. */
  rate: Cents;
  taxable: boolean;
}

export interface TaxRate {
  id: string;
  label: string;
  /** Percent, e.g. 7.25. */
  rate: number;
}

/**
 * M8-FX slice 4: a document's currency and stored rate as list endpoints send them (both optional: older builds and
 * home documents may send neither). The lists show the home equivalent only for a foreign document.
 */
export interface DocFxFields {
  /** The document's currency code, upper case. */
  currency?: string;
  /** Stored rate as canonical decimal text ("1.1"). */
  exchangeRate?: string;
}

export interface InvoiceSummary extends DocFxFields {
  id: string;
  invoiceNo: string;
  customerId: string;
  customerName: string;
  invoiceDate: string;
  dueDate: string;
  total: Cents;
  /** Open balance. */
  balance: Cents;
  paid: Cents;
  delivered: boolean;
}

export interface InvoiceLineInput {
  productId: string;
  description: string;
  qty: number;
  /** Decimal rate in currency units (may carry more than 2 decimals). */
  rate: number;
  taxRateId: string | null;
}

export interface InvoiceInput {
  customerId: string;
  invoiceDate: string;
  dueDate: string;
  /** Blank lets the engine auto-number. */
  invoiceNo: string;
  /** Engine term id, null to clear, undefined when terms are not sent (built-in list). */
  termId?: string | null;
  poNumber: string;
  message: string;
  discount: { kind: 'percent' | 'value'; value: number } | null;
  lines: InvoiceLineInput[];
  /** B2: the estimate this new invoice converts in full (engine `from_estimate_id`). */
  fromEstimateId?: string;
  /** B3: open delayed charges/credits to add as lines (saved through `/api/ob/sale-invoices`). */
  delayedTransactionIds?: string[];
  /** M7-3b: unbilled billable charges to add as lines (the engine writes the lines; never sent as entries). */
  billableCharges?: { id: string; markupPercent?: number }[];
  /** M8 P7: attachment keys; always sent by the form (on edit the engine unlinks files left out). */
  attachments?: string[];
  /** M8-FX slice 3: home units per 1 foreign unit (decimal string); only on a foreign document. */
  exchangeRate?: string;
}

export interface InvoiceDetail extends InvoiceSummary {
  termId: string | null;
  poNumber: string;
  message: string;
  discount: { kind: 'percent' | 'value'; value: number } | null;
  lines: (InvoiceLineInput & { amount: Cents })[];
  subtotal: Cents;
  /** M8 P7: files attached to the invoice. */
  attachments?: AttachmentFile[];
  /** M8 P9b (G22): the bad-debt write-off on this invoice; null or absent when none. */
  writtenOff?: InvoiceWriteOff | null;
  /** M8-FX slice 3: the stored rate as text ('' when none). */
  exchangeRate?: string;
}

/** M8 P9b (G22): an invoice's open balance written off to an expense account. */
export interface InvoiceWriteOff {
  amount: Cents;
  date: string;
  expenseAccountId: string | null;
}

export interface InvoiceWriteOffInput {
  date: string;
  expenseAccountId: string;
  reason: string;
}

export interface OpenInvoice {
  id: string;
  invoiceNo: string;
  invoiceDate: string;
  dueDate: string;
  total: Cents;
  balance: Cents;
  /** M8 P6: a saved payment's row the engine didn't return the invoice for; its Payment can't be changed here. */
  locked?: boolean;
  /** fx-3b: the open balance in home currency at the invoice's rate (engine `due_amount_home`), foreign rows only. */
  balanceHome?: Cents;
}

export interface DepositAccount {
  id: string;
  name: string;
  isUndepositedFunds: boolean;
}

export interface PaymentInput {
  customerId: string;
  paymentDate: string;
  amount: Cents;
  referenceNo: string;
  depositAccountId: string;
  memo: string;
  entries: { invoiceId: string; amount: Cents }[];
  /** M8-FX slice 3: home units per 1 foreign unit (decimal string); only on a foreign document. */
  exchangeRate?: string;
}

export interface PaymentSummary extends DocFxFields {
  id: string;
  paymentNo: string;
  customerId: string;
  paymentDate: string;
  amount: Cents;
  /** Received but not applied to an invoice (nor refunded): the customer's credit. */
  unapplied?: Cents;
}

export interface Capabilities {
  /** A4 customers (payment terms, sub-customers, tax exempt, credit limit) installed and reachable. */
  customerProfiles: boolean;
  /** A4 answered with a server error: profile data can't be read or saved right now. */
  customerProfilesUnavailable: boolean;
}

/** Totals the engine reports, to warn when a list shows only the first page. */
export interface ListTotals {
  invoices: number;
  payments: number;
  /** P4c: the engine filters these lists by customer only in the browser, so the limit applies there too. */
  salesReceipts: number;
  creditMemos: number;
}

/** Rows a list screen loads (no server paging yet). */
export const LIST_LIMIT = 1000;
/** Rows the customer deposit and purchase order lists ask for (one page, no more). */
export const DEPOSIT_LIST_LIMIT = 200;
export const PURCHASE_ORDER_LIST_LIMIT = 200;

// ---------------------------------------------------------------------------------------------------------------
// Expenses, bills and the chart of accounts (M3 slice 2, docs/evenbooks/design/m3-expenses-bills-coa.md)
// ---------------------------------------------------------------------------------------------------------------

export interface Vendor {
  id: string;
  displayName: string;
  company?: string;
  email?: string;
  phone?: string;
  /** Multi-line mailing address for the bill form. */
  mailingAddress: string;
  openBalance: Cents;
  active: boolean;
  currency: string;
}

/** A row of the chart of accounts. */
export interface Account {
  id: string;
  name: string;
  /** Account number ('' when none). */
  code: string;
  /** Engine account type key, e.g. `bank`, `other-current-asset`, `expense`. */
  accountType: string;
  /** A3 detail type key; null when unset or A3 is not installed. */
  detailType: string | null;
  parentId: string | null;
  description: string;
  active: boolean;
  /** Engine balance in cents (normal-signed); null when the engine reports none. */
  balance: Cents | null;
  /** Balance-sheet account (QBO shows a balance only for these). */
  balanceSheet: boolean;
  /** Engine system account (type and some fields locked). */
  system: boolean;
  /** M8-FX: the account's currency code; null when the engine reports none (home). */
  currency?: string | null;
  /** Engine system-account slug (e.g. `undeposited-funds`); null/absent for user accounts. */
  slug?: string | null;
}

export interface AccountInput {
  name: string;
  code: string;
  /** Create only: the engine does not allow changing an account's type. */
  accountType: string;
  /** Sent only when A3 is installed. */
  detailType: string | null;
  parentId: string | null;
  description: string;
  /** M8-FX, create only: a foreign currency for cash, bank and credit card accounts; null = home. */
  currency?: string | null;
}

/** Engine account type (`/api/accounts/types`). */
export interface AccountTypeInfo {
  key: string;
  label: string;
  rootType: string;
  balanceSheet: boolean;
}

/** A3 detail type from `/api/ob/account-detail-types`. */
export interface DetailType {
  key: string;
  label: string;
  description: string;
  accountTypes: string[];
  isDefaultFor: string[];
}

export interface DimensionOption {
  id: string;
  name: string;
}

/** A2 class/location tracking. Both `enabled: false` when A2 is not installed. */
export interface Dimensions {
  classes: {
    enabled: boolean;
    categoryId: string | null;
    perTransaction: boolean;
    options: DimensionOption[];
  };
  locations: { enabled: boolean; categoryId: string | null; label: string; options: DimensionOption[] };
}

/** Class (per line) and Location (per transaction) tags; null = not specified. */
export interface LineTags {
  classId: string | null;
}

/** M7-3b: a purchase line billed on to a customer. Omitted when the billable setting is off. */
export interface BillableTags {
  billable?: boolean;
  billableCustomerId?: string | null;
}

/**
 * M7-3c: the stored line's engine id (bill entry / expense category). Sent back on edit so the engine keeps the line
 * and what points at it (purchase order receipts); never sent on create.
 */
export interface EntryRef {
  entryId?: string;
}

export interface CategoryLineInput extends LineTags, BillableTags, EntryRef {
  accountId: string;
  description: string;
  amount: Cents;
}

export interface ItemLineInput extends LineTags, BillableTags, EntryRef {
  productId: string;
  description: string;
  qty: number;
  /** Decimal rate in currency units. */
  rate: number;
}

export interface ExpenseInput {
  payeeId: string;
  paymentAccountId: string;
  paymentDate: string;
  /** Ref no. (Check no. on a check). */
  refNo: string;
  memo: string;
  locationId: string | null;
  lines: CategoryLineInput[];
  /** M7-3c: purchase order lines to receive; the engine appends them after `lines`. */
  purchaseOrderLines?: PurchaseOrderReceipt[];
  /** M8 P7: attachment keys; always sent by the form (on edit the engine unlinks files left out). */
  attachments?: string[];
}

export interface ExpenseSummary {
  id: string;
  paymentDate: string;
  refNo: string;
  payeeId: string;
  payeeName: string;
  paymentAccountId: string;
  paymentAccountName: string;
  /** Category account name, or "-Split-" with several lines (QBO wording). */
  category: string;
  total: Cents;
}

export interface ExpenseDetail extends ExpenseSummary {
  memo: string;
  locationId: string | null;
  lines: CategoryLineInput[];
  /** M8 P7: files attached to the expense. */
  attachments?: AttachmentFile[];
}

export interface BillInput {
  vendorId: string;
  billDate: string;
  dueDate: string;
  billNo: string;
  memo: string;
  locationId: string | null;
  categoryLines: CategoryLineInput[];
  itemLines: ItemLineInput[];
  /** M7-3c: purchase order lines to receive; the engine appends them after the other lines. */
  purchaseOrderLines?: PurchaseOrderReceipt[];
  /** M8 P7: attachment keys; always sent by the form (on edit the engine unlinks files left out). */
  attachments?: string[];
  /** M8-FX slice 3: home units per 1 foreign unit (decimal string); only on a foreign document. */
  exchangeRate?: string;
}

export interface BillSummary extends DocFxFields {
  id: string;
  billNo: string;
  vendorId: string;
  vendorName: string;
  billDate: string;
  dueDate: string;
  total: Cents;
  balance: Cents;
  paid: Cents;
  open: boolean;
}

export interface BillDetail extends BillSummary {
  memo: string;
  locationId: string | null;
  categoryLines: CategoryLineInput[];
  itemLines: (ItemLineInput & { amount: Cents })[];
  /** M8 P7: files attached to the bill. */
  attachments?: AttachmentFile[];
  /** M8-FX slice 3: the stored rate as text ('' when none). */
  exchangeRate?: string;
}

export interface BillPaymentLine {
  billId: string;
  vendorId: string;
  amount: Cents;
  /** M8-FX slice 3: the rate for a foreign vendor's bill (decimal string); absent at home. */
  exchangeRate?: string;
}

/** P4d: one vendor credit used in Pay bills, spread over the bills it settles. */
export interface VendorCreditUse {
  vendorCreditId: string;
  entries: { billId: string; amount: Cents }[];
}

export interface PayBillsInput {
  paymentAccountId: string;
  paymentDate: string;
  payments: BillPaymentLine[];
  /** P4d: vendor credits applied with the payments, in the same engine transaction. */
  vendorCredits?: VendorCreditUse[];
  /** One key per Save click, so a retry can't pay twice. */
  idempotencyKey?: string;
}

/** Outcome per vendor: pay bills posts one bill payment per vendor. */
export interface PayBillsResult {
  paid: { vendorId: string; paymentId: string; amount: Cents }[];
  failed: { vendorId: string; message: string } | null;
}

/** Product or service a bill can buy. */
export interface PurchaseProduct {
  id: string;
  name: string;
  sku: string;
  description: string;
  /** Cost in cents. */
  cost: Cents;
  /** Stock-tracked: its lines cannot be negative. */
  inventory?: boolean;
}

// B1 customer deposits (retainers) held as a liability (design/b1-deposits-retainers.md).

export type CustomerDepositStatus = 'open' | 'partially_applied' | 'closed' | 'voided';

export interface CustomerDepositAllocation {
  id: string;
  /** `invoice` = applied to an invoice; `refund` = paid back to the customer. */
  type: 'invoice' | 'refund';
  invoiceId: string | null;
  accountId: string | null;
  date: string;
  amount: Cents;
  referenceNo: string;
  voided: boolean;
}

export interface CustomerDeposit {
  id: string;
  customerId: string;
  customerName: string;
  depositDate: string;
  referenceNo: string;
  paymentMethod: string;
  memo: string;
  depositAccountId: string;
  liabilityAccountId: string;
  amount: Cents;
  applied: Cents;
  refunded: Cents;
  /** Unused part of the deposit. */
  remaining: Cents;
  status: CustomerDepositStatus;
  allocations: CustomerDepositAllocation[];
}

export interface CustomerDepositInput {
  customerId: string;
  depositDate: string;
  amount: Cents;
  depositAccountId: string;
  /** null = the default Customer Deposits account (created by the engine on first use). */
  liabilityAccountId: string | null;
  referenceNo: string;
  paymentMethod: string;
  memo: string;
}

export interface ApplyDepositInput {
  date: string;
  entries: { invoiceId: string; amount: Cents }[];
}

export interface RefundDepositInput {
  date: string;
  accountId: string;
  amount: Cents;
  referenceNo: string;
  memo: string;
}

/** Company fiscal year (B4). Dates are ISO `YYYY-MM-DD`. */
export interface FiscalYearSettings {
  /** First month of the fiscal year, 1 (January) to 12 (December). */
  startMonth: number;
  thisFiscalYear: { from: string; to: string };
  lastFiscalYear: { from: string; to: string };
  /** False when the engine has no fiscal-year endpoint (start month shown read-only as January). */
  editable: boolean;
}

export type ClosingDateMode = 'warn' | 'password';

/** Close the books (A1 closing date). */
export interface ClosingDateSettings {
  closingDate: string | null;
  mode: ClosingDateMode;
  hasPassword: boolean;
}

export interface ClosingDateInput {
  closingDate: string;
  mode: ClosingDateMode;
  /** New password; omitted keeps the stored one. */
  password?: string;
}

/** A saved (custom) report: a catalogue report plus the viewer's customisation (C3). */
export interface SavedReport {
  id: string;
  name: string;
  reportType: string;
  options: Record<string, unknown>;
  createdAt: string | null;
  /** M7.4d: report group, and whether the report is shared with everyone (false = only its creator). */
  groupId?: number | null;
  shared?: boolean;
}

export interface SavedReportInput {
  name: string;
  reportType: string;
  options: Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------------------------
// Recurring transactions (B4, docs/evenbooks/design/b4-recurring.md)
// ---------------------------------------------------------------------------------------------------------------

export type RecurringTxnType =
  | 'invoice'
  | 'sales_receipt'
  | 'estimate'
  | 'credit_memo'
  | 'bill'
  | 'expense'
  | 'vendor_credit'
  | 'journal_entry'
  | 'transfer';
export type RecurringScheduleType = 'scheduled' | 'reminder' | 'unscheduled';
export type RecurringFrequency = 'day' | 'week' | 'month' | 'year';
export type RecurringStatus = 'active' | 'paused' | 'completed';

/** The "Make recurring" header: template name, type and schedule (QBO field order). */
export interface RecurringScheduleInput {
  name: string;
  scheduleType: RecurringScheduleType;
  frequency: RecurringFrequency;
  repeatInterval: number;
  startDate: string;
  /** One end condition at most: a date or a count. */
  endDate: string | null;
  maxOccurrences: number | null;
  daysInAdvance: number;
  remindDaysBefore: number;
}

export interface RecurringTemplate extends RecurringScheduleInput {
  id: string;
  txnType: RecurringTxnType;
  /** "Bill", "Journal Entry", … as the engine labels it. */
  txnTypeLabel: string;
  status: RecurringStatus;
  intervalLabel: string;
  previousDate: string | null;
  nextDate: string | null;
  contactName: string;
  /** Before tax. */
  amount: Cents;
  lastError: string | null;
}

/** The transaction a form turns into a template. */
export type RecurringSource =
  | { txnType: 'invoice'; input: InvoiceInput }
  | { txnType: 'expense'; input: ExpenseInput }
  | { txnType: 'bill'; input: BillInput }
  // G29: a journal entry template (usually Unscheduled, used from the list like a saved journal).
  | { txnType: 'journal_entry'; input: JournalInput };

/** A transaction created from a template ("Use" or "Run now"). */
export interface RecurringResult {
  txnType: RecurringTxnType;
  txnId: string;
  date: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Products and services, vendors, journal entries, transaction lists, settings (M3 slice 3,
// docs/evenbooks/design/m3-slice3.md)
// ---------------------------------------------------------------------------------------------------------------

export type ItemType = 'service' | 'non-inventory' | 'inventory';

/** A row of Products and services (and what the item form edits). */
export interface Item {
  id: string;
  name: string;
  /** '' when none. */
  sku: string;
  type: ItemType;
  active: boolean;
  sellable: boolean;
  salesDescription: string;
  /** Sales price/rate in cents; null when not set. */
  salesPrice: Cents | null;
  /**
   * The engine's sell price at full precision (thousandths; the engine keeps 3 decimals), for prefilling hourly
   * time rates without the cents rounding of `salesPrice`. Only engine data carries it; null when not set.
   */
  salesPriceMills?: Mills | null;
  incomeAccountId: string | null;
  /** Engine tax rate id; null = not taxable. */
  salesTaxRateId: string | null;
  purchasable: boolean;
  purchaseDescription: string;
  /** Cost in cents; null when not set. */
  cost: Cents | null;
  expenseAccountId: string | null;
  /** Inventory items only. */
  inventoryAccountId: string | null;
  /** Inventory items only (engine quantity on hand). */
  qtyOnHand: number | null;
  reorderPoint: number | null;
}

export type ItemInput = Omit<Item, 'id' | 'active' | 'qtyOnHand'>;

/** Full vendor record for the detail page and the vendor form. */
export interface VendorDetail extends Vendor {
  salutation?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  mobile?: string;
  website?: string;
  note?: string;
  /** QBO "Account no." (engine `code`). */
  accountNo?: string;
  billing: Address;
}

export interface VendorInput {
  salutation: string;
  firstName: string;
  lastName: string;
  company: string;
  displayName: string;
  email: string;
  phone: string;
  mobile: string;
  website: string;
  note: string;
  accountNo: string;
  currency: string;
  billing: Address;
  /** Create only. */
  openingBalance: Cents | null;
  openingBalanceAt: string;
}

export interface BillPaymentSummary extends DocFxFields {
  id: string;
  paymentNo: string;
  vendorId: string;
  vendorName: string;
  paymentDate: string;
  paymentAccountName: string;
  amount: Cents;
}

export interface JournalLineInput {
  accountId: string;
  /** Cents; 0 when the line is a credit. */
  debit: Cents;
  /** Cents; 0 when the line is a debit. */
  credit: Cents;
  description: string;
  /** Customer or vendor (QBO "Name"); required on A/R and A/P lines. */
  contactId: string | null;
  /** A2 class; null = none. */
  classId: string | null;
}

export interface JournalInput {
  date: string;
  /** Required: the engine refuses a blank journal no. (design note, engine gaps). */
  journalNo: string;
  memo: string;
  /** A2 location (whole entry). */
  locationId: string | null;
  lines: JournalLineInput[];
}

export interface JournalSummary {
  id: string;
  journalNo: string;
  date: string;
  memo: string;
  /** Total debits in cents. */
  total: Cents;
  /** False for a draft, which has not posted to the books. */
  published: boolean;
}

export interface JournalDetail extends JournalSummary {
  locationId: string | null;
  lines: JournalLineInput[];
}

export interface CompanyAddress {
  address1: string;
  address2: string;
  city: string;
  stateProvince: string;
  postalCode: string;
  phone: string;
}

/** Settings → Company and the organization fields of Advanced (`/api/organization`). */
export interface CompanySettings {
  name: string;
  industry: string;
  taxNumber: string;
  /** ISO country; read-only. */
  location: string;
  /** Home currency; read-only. */
  baseCurrency: string;
  /** Lower-case month, e.g. `january` (first month of fiscal year). */
  fiscalYear: string;
  /** One of the engine's date formats, e.g. `MM/DD/yyyy`. */
  dateFormat: string;
  timezone: string;
  address: CompanyAddress;
}

export type CompanySettingsInput = Partial<Omit<CompanySettings, 'location' | 'baseCurrency'>>;

/** Engine preferences (`/api/settings`) the settings screens edit. */
export interface Preferences {
  accountingBasis: 'accrual' | 'cash';
  /** Auto-number invoices (QBO "Custom transaction numbers" off). */
  invoiceAutoNumber: boolean;
  invoicePrefix: string;
  invoiceNextNumber: string;
  /** Default message shown on invoices. */
  invoiceMessage: string;
  invoiceTermsAndConditions: string;
  /** G39: the same numbering and default notes for estimates, sales receipts and credit memos (engine credit notes). */
  estimateAutoNumber: boolean;
  estimatePrefix: string;
  estimateNextNumber: string;
  estimateMessage: string;
  estimateTermsAndConditions: string;
  receiptAutoNumber: boolean;
  receiptPrefix: string;
  receiptNextNumber: string;
  receiptMessage: string;
  receiptTermsAndConditions: string;
  creditMemoAutoNumber: boolean;
  creditMemoPrefix: string;
  creditMemoNextNumber: string;
  creditMemoMessage: string;
  creditMemoTermsAndConditions: string;
  /** Default payment account for expenses; null = first bank account. */
  expensePaymentAccountId: string | null;
  /** Default payment account for Pay bills; null = first bank account. */
  billPaymentAccountId: string | null;
  /** G27 "Enable account numbers": every new or edited account needs a number (engine `account_code_required`). */
  accountNumbersRequired: boolean;
  /** No two accounts share a number (engine `account_code_unique`, on by default). */
  accountNumbersUnique: boolean;
  /** G39 default accounts for new items (engine `items` group); null = chosen automatically. Income: products. */
  itemIncomeAccountId: string | null;
  /** Cost account for new inventory items. */
  itemCostAccountId: string | null;
  /** Inventory asset account for new inventory items. */
  itemInventoryAccountId: string | null;
}

/** A2 settings as stored (Settings → Advanced → Categories). */
export interface DimensionSettings {
  trackClasses: boolean;
  /** Assign classes: one to each row (false) or one to the entire transaction (true). */
  classPerTransaction: boolean;
  trackLocations: boolean;
  locationLabel: string;
}

// ---------------------------------------------------------------- C2 sales tax (design/c2-sales-tax-web.md)

export type FilingFrequency = 'monthly' | 'quarterly' | 'annual';
export type ReportingMethod = 'accrual' | 'cash';

export interface TaxAgency {
  id: string;
  name: string;
  filingFrequency: FilingFrequency;
  /** First day of the first filing period. */
  startDate: string;
  reportingMethod: ReportingMethod;
  registrationNumber: string;
  active: boolean;
  rateIds: string[];
}

export interface TaxAgencyInput {
  name: string;
  filingFrequency: FilingFrequency;
  startDate: string;
  reportingMethod: ReportingMethod;
  registrationNumber: string;
  /** Edit only. */
  active?: boolean;
}

/** Collected + adjusted - paid = owed, all in cents. */
export interface TaxAmounts {
  collected: Cents;
  adjusted: Cents;
  paid: Cents;
  owed: Cents;
}

export interface TaxPeriod extends TaxAmounts {
  periodStart: string;
  periodEnd: string;
  filed: boolean;
  filedAt: string | null;
  /** The amounts frozen when the return was filed. */
  filedAmounts: TaxAmounts | null;
}

export interface TaxPeriods {
  agencyId: string;
  agencyName: string;
  filingFrequency: FilingFrequency;
  basis: ReportingMethod;
  periods: TaxPeriod[];
  truncated: boolean;
}

export interface SalesTaxRateComponent {
  id: string;
  name: string;
  rate: number;
  agencyId: string | null;
  agencyName: string | null;
}

export interface SalesTaxRate {
  id: string;
  name: string;
  code: string;
  /** Percent, e.g. 7.25 (not money). */
  rate: number;
  active: boolean;
  isCombined: boolean;
  agencyId: string | null;
  agencyName: string | null;
  components: SalesTaxRateComponent[];
  /** null when it couldn't be read (an edit then leaves it unchanged). */
  description: string | null;
}

export interface CombinedRateInput {
  name: string;
  code: string;
  /** undefined: leave the saved description as it is. */
  description?: string;
  componentIds: string[];
}

export interface LiabilityRateLine {
  taxRateId: string;
  name: string;
  rate: number;
  collected: Cents;
}

export interface AgencyLiability extends TaxAmounts {
  agencyId: string;
  agencyName: string;
  rates: LiabilityRateLine[];
}

export interface LiabilityReport {
  fromDate: string | null;
  toDate: string | null;
  basis: ReportingMethod;
  agencies: AgencyLiability[];
  unassigned: { collected: Cents; other: Cents; owed: Cents; rates: LiabilityRateLine[] };
  totals: TaxAmounts;
  /** Tax on bills and vendor credits, company-wide; null when filtered to one agency. */
  purchaseTax: Cents | null;
  ledgerBalance: Cents | null;
}

export interface LiabilityQuery {
  fromDate?: string;
  toDate?: string;
  basis?: ReportingMethod;
  agencyId?: string;
}

export type TaxDocType = 'payment' | 'adjustment';
export type AdjustmentReason = 'prior_period_error' | 'credit' | 'penalty_interest' | 'other';

export interface TaxPaymentDoc {
  id: string;
  type: TaxDocType;
  agencyId: string;
  periodStart: string;
  periodEnd: string;
  date: string;
  /** Payments are positive; adjustments are + (more owed) or - (less owed). */
  amount: Cents;
  bankAccountId: string | null;
  accountId: string | null;
  reason: AdjustmentReason | null;
  referenceNo: string;
  memo: string;
  voided: boolean;
  voidReason: string;
}

export interface TaxPaymentInput {
  agencyId: string;
  periodStart: string;
  paymentDate: string;
  amount: Cents;
  bankAccountId: string;
  referenceNo: string;
  memo: string;
  fileReturn: boolean;
}

export interface TaxAdjustmentInput {
  agencyId: string;
  periodStart: string;
  adjustmentDate: string;
  /** Signed cents: + increases what is owed, - decreases it. */
  amount: Cents;
  accountId: string;
  reason: AdjustmentReason;
  memo: string;
}

/** What the signed-in user may do in Sales tax (from the engine's role abilities). */
export interface SalesTaxAbilities {
  /** Add agencies and combined rates (TaxRate Create). */
  create: boolean;
  /** Edit agencies, assign rates, edit combined rates (TaxRate Edit). */
  edit: boolean;
  /** File and reopen returns (TaxRate Edit). */
  file: boolean;
  pay: boolean;
  adjust: boolean;
  voidPayment: boolean;
  voidAdjustment: boolean;
}

// M7-3a 1099 tracking (design/m7-po-1099-mileage.md). Amounts are cents.
export type TaxIdType = 'ein' | 'ssn';

export interface VendorTaxProfile {
  vendorId: string;
  track1099: boolean;
  taxIdType: TaxIdType | null;
  /** e.g. `***-**-1234`; the full ID never reaches the browser. */
  taxIdMasked: string | null;
  hasTaxId: boolean;
  /** False when the server has no tax ID encryption key (IDs can't be stored). */
  encryptionAvailable: boolean;
}

export interface VendorTaxProfileInput {
  track1099: boolean;
  taxIdType?: TaxIdType | null;
  /** Omit to keep the stored ID; null clears it. */
  taxId?: string | null;
}

export interface TaxFormBox {
  code: string;
  name: string;
  threshold: Cents;
}

export interface TaxFormBoxes {
  year: number;
  thresholdsSourceYear: number;
  provisional: boolean;
  boxes: TaxFormBox[];
}

export interface TaxFormAccountBox {
  accountId: string;
  box: string;
}

export interface Vendor1099SummaryRow {
  vendorId: string;
  vendorName: string;
  taxIdMasked: string | null;
  missingTaxId: boolean;
  boxes: Record<string, Cents>;
  total: Cents;
  aboveThreshold: boolean;
}

export interface Vendor1099Summary {
  year: number;
  include: 'above_threshold' | 'all';
  thresholds: Record<string, Cents>;
  provisional: boolean;
  vendors: Vendor1099SummaryRow[];
  totals: { boxes: Record<string, Cents>; total: Cents };
}

export interface Vendor1099DetailRow {
  date: string;
  vendorId: string;
  vendorName: string;
  documentType: 'expense' | 'bill_payment' | 'vendor_credit';
  documentNumber: string | null;
  billNumber: string | null;
  accountName: string;
  box: string;
  amount: Cents;
  /** Excluded rows only: credit_card, voided, draft or vendor_credit. */
  reason?: string;
}

export interface Vendor1099Detail {
  year: number;
  rows: Vendor1099DetailRow[];
  excluded: Vendor1099DetailRow[];
}

// M7.2 projects, time tracking and labor cost (design/m7-projects-time-web.md).
export type ProjectStatus = 'in_progress' | 'completed' | 'canceled';

export interface Project {
  id: string;
  name: string;
  customerId: string;
  customerName: string;
  status: ProjectStatus;
  startDate: string | null;
  endDate: string | null;
  description: string;
  costEstimate: Cents | null;
}

export interface ProjectInput {
  name: string;
  customerId: string;
  startDate: string | null;
  endDate: string | null;
  description: string;
  costEstimate: Cents | null;
}

/** Profit figures of a project. The cost fields are undefined when the role can't view costs. */
export interface ProjectFigures {
  income: Cents;
  costsInBooks?: Cents;
  /** Time × cost rate; not in the books. */
  laborCost?: Cents;
  totalCosts?: Cents;
  profit?: Cents;
  /** Percent with up to 2 decimals; null when income is zero. */
  marginPercent?: number | null;
}

export interface ProjectSummary extends ProjectFigures {
  unbilledTimeAmount: Cents;
  /** Billable hours (2 decimals). */
  hours: number;
}

export interface ProjectProfitRow extends Required<Omit<ProjectFigures, 'marginPercent'>> {
  projectId: string;
  name: string;
  customerName: string;
  status: ProjectStatus;
  marginPercent: number | null;
}

export interface ProjectProfitability {
  rows: ProjectProfitRow[];
  totals: Required<Omit<ProjectFigures, 'marginPercent'>> & { marginPercent: number | null };
}

export interface ProjectSettings {
  projectsEnabled: boolean;
  timeBillableByDefault: boolean;
  /** First day of the week, 0 = Sunday. */
  weekStart: number;
}

export type WorkerType = 'employee' | 'vendor';

export interface Employee {
  id: string;
  displayName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  active: boolean;
  /**
   * Per hour, in thousandths (`lib/rate.ts`); null when not set; undefined when the engine leaves it out (a role
   * that can view time but not manage employees gets only id, name and status).
   */
  defaultBillRate?: Mills | null;
  notes: string;
}

export type EmployeeInput = Omit<Employee, 'id' | 'active' | 'defaultBillRate'> & {
  defaultBillRate: Mills | null;
};

export interface CostRate {
  /** Per hour, in thousandths (DECIMAL(13,3) in the engine). */
  costRate: Mills;
  effectiveFrom: string;
}

/** Billing state of a time entry. */
export type TimeStatus = 'not_billable' | 'unbilled' | 'billed';

export interface TimeActivity {
  id: string;
  workerType: WorkerType;
  workerId: string;
  date: string;
  customerId: string | null;
  projectId: string | null;
  itemId: string | null;
  description: string;
  minutes: number;
  startTime: string | null;
  endTime: string | null;
  breakMinutes: number | null;
  billable: boolean;
  /** Per hour, in thousandths. */
  billRate: Mills | null;
  billableAmount: Cents;
  /** Only when the role can view costs. */
  laborCost?: Cents;
  status: TimeStatus;
  invoiceId: string | null;
}

export interface TimeActivityInput {
  workerType: WorkerType;
  workerId: string;
  date: string;
  customerId: string | null;
  projectId: string | null;
  itemId: string | null;
  billable: boolean;
  /** Per hour, in thousandths. null on billable time lets the engine pick the default (employee, then item). */
  billRate: Mills | null;
  description: string;
  /** Duration when no start/end time is given. */
  minutes?: number;
  startTime?: string | null;
  endTime?: string | null;
  breakMinutes?: number | null;
}

/** A time list as read: `rows` can be partial when the engine has more than the web reads (`total`). */
export interface TimeActivityList {
  rows: TimeActivity[];
  total: number;
}

export interface TimeActivityQuery {
  from?: string;
  to?: string;
  workerType?: WorkerType;
  workerId?: string;
  customerId?: string;
  projectId?: string;
  billable?: boolean;
  status?: 'unbilled' | 'billed';
}

export interface TimesheetCell {
  id: string | null;
  date: string;
  minutes: number;
  status?: TimeStatus;
}

export interface TimesheetRow {
  customerId: string | null;
  projectId: string | null;
  itemId: string | null;
  billable: boolean;
  /** Per hour, in thousandths; null on billable time lets the engine pick the default. */
  billRate: Mills | null;
  description: string;
  cells: TimesheetCell[];
}

export interface Timesheet {
  workerType: WorkerType;
  workerId: string;
  weekDates: string[];
  rows: TimesheetRow[];
}

export interface TimesheetInput {
  workerType: WorkerType;
  workerId: string;
  weekOf: string;
  rows: TimesheetRow[];
}

export interface TimeReportRow {
  id: string;
  date: string;
  workerName: string;
  customerName: string;
  projectName: string;
  itemName: string;
  description: string;
  minutes: number;
  billable: boolean;
  amount: Cents;
  status: TimeStatus;
}

export interface TimeReportGroup {
  key: string;
  name: string;
  rows: TimeReportRow[];
  minutes: number;
  amount: Cents;
}

// --- M7-3b billable expenses (modules/ob/Billables) ------------------------------------------------------------

/** Settings → Expenses → Billable expenses. Percent values are plain numbers (e.g. 12.5). */
export interface BillableSettings {
  enabled: boolean;
  defaultMarkupPercent: number;
  /** Income account the invoice line credits; the engine creates one when billable is first turned on. */
  incomeAccountId: string | null;
  /** Markup income account; null = the income account. */
  markupAccountId: string | null;
}

export type BillableSourceType = 'expense' | 'bill' | 'trip' | 'time';

/** One billable expense/bill line waiting to go on (or already on) a customer's invoice. */
export interface BillableCharge {
  id: string;
  sourceType: BillableSourceType;
  sourceId: string;
  sourceLineIndex: number;
  sourceDate: string;
  sourceNumber: string | null;
  projectId: string | null;
  customerId: string;
  description: string | null;
  cost: Cents;
  currencyCode: string;
  status: 'unbilled' | 'billed';
  markupPercent: number | null;
  markupAmount: Cents;
  invoiceId: string | null;
}

/** A charge picked in the "Add to invoice" drawer with its markup in thousandths of a percent (10 % = 10000). */
export interface PickedCharge {
  charge: BillableCharge;
  markupMilli: number;
}

// M7.4c budgets (design-drafts/m7-item4.md "M7.4c Budgets UI").
export type BudgetInterval = 'month' | 'quarter' | 'year';
export type BudgetSubdivideBy = 'none' | 'class' | 'location' | 'customer';
export type BudgetSection = 'income' | 'cost_of_goods_sold' | 'expenses' | 'other_income' | 'other_expenses';

export interface Budget {
  id: string;
  name: string;
  /** Calendar year in which the fiscal year starts. */
  fiscalYear: number;
  interval: BudgetInterval;
  subdivideBy: BudgetSubdivideBy;
  fromDate: string;
  toDate: string;
  /** True once any amount is saved (Subdivide by is then locked). */
  hasLines: boolean;
  createdAt: string | null;
  /**
   * Set by Add budget only: cents of pre-filled actuals left out because they had no class, location or
   * customer (a subdivided budget has no "Not specified" row).
   */
  prefillUnassigned?: number;
}

export interface BudgetInput {
  name: string;
  fiscalYear: number;
  interval: BudgetInterval;
  subdivideBy: BudgetSubdivideBy;
  /** Pre-fill from the actuals of this fiscal year; null = no pre-fill. */
  prefillYear: number | null;
  basis?: 'accrual' | 'cash';
}

export interface BudgetUpdate {
  name?: string;
  interval?: BudgetInterval;
  subdivideBy?: BudgetSubdivideBy;
}

/** One grid column: `key` is the first month of the period (YYYY-MM-DD). */
export interface BudgetPeriod {
  key: string;
  label: string;
  months: string[];
}

export interface BudgetGridAccount {
  id: string;
  name: string;
  code: string | null;
  accountType: string;
  section: BudgetSection;
  parentAccountId: string | null;
  /** Amount per period key, integer cents. */
  cells: Record<string, Cents>;
  total: Cents;
}

export interface BudgetGrid {
  budget: Budget;
  /** The subdivision shown (null for budgets not subdivided). */
  subdivisionId: string | null;
  subdivisions: { id: string; name: string }[];
  periods: BudgetPeriod[];
  accounts: BudgetGridAccount[];
}

/** One changed grid cell: the server splits a quarter/year amount across its months; 0 clears. */
export interface BudgetCellChange {
  accountId: string;
  period: string;
  amount: Cents;
}

// M7-3d mileage (design/m7-po-1099-mileage.md). Miles are hundredths, rates per mile
// are ten-thousandths (lib/scaled.ts), deductions are cents. Trips post nothing to the books.
export type TripPurposeType = 'business' | 'personal';

export interface Vehicle {
  id: string;
  name: string;
  description: string;
  active: boolean;
}

export interface VehicleInput {
  name: string;
  description: string;
  active: boolean;
}

export interface Trip {
  id: string;
  tripDate: string;
  vehicleId: string;
  vehicleName: string;
  /** Hundredths of a mile. */
  miles: number;
  purposeType: TripPurposeType;
  purpose: string;
  startPlace: string;
  endPlace: string;
  customerId: string | null;
  customerName: string;
  billable: boolean;
  /** Cents; null for a personal trip or a business trip no rate covers. */
  deduction: Cents | null;
  /** M7-3d-c: where the trip is in billing (read from its billable charge). */
  billingStatus: TripBillingStatus;
  /** Cents the trip bills at (miles × billable rate); null without a charge. */
  billableAmount: Cents | null;
  /** The invoice that bills the trip, while billed. */
  invoiceId: string | null;
}

/** M7-3d-c: not billable, billable but no billable rate set, waiting for an invoice, or on one. */
/** `not_priced`: billable, a rate is set, but the trip has no charge yet (saved before billing existed). */
export type TripBillingStatus = 'not_billable' | 'no_rate' | 'not_priced' | 'unbilled' | 'billed';

export interface TripInput {
  tripDate: string;
  vehicleId: string;
  /** Hundredths of a mile. */
  miles: number;
  purposeType: TripPurposeType;
  purpose: string;
  startPlace: string;
  endPlace: string;
  customerId: string | null;
  billable: boolean;
}

export interface TripQuery {
  from?: string;
  to?: string;
  vehicleId?: string;
  purposeType?: TripPurposeType;
  customerId?: string;
  /** Column to sort every matching trip by (newest first without it). */
  sort?: TripColumn;
  direction?: 'asc' | 'desc';
  /** Column filters, keyed by column; the engine applies them before paging. */
  columnFilters?: Partial<Record<TripColumn, ColumnFilter>>;
  /** 1-based. */
  page?: number;
  pageSize?: number;
}

/** Columns of the trips list the engine sorts and filters (its allowlist). */
export type TripColumn =
  'date' | 'vehicle' | 'purposeType' | 'miles' | 'purpose' | 'customer' | 'billing' | 'deduction';

export interface TripList {
  rows: Trip[];
  page: number;
  pageSize: number;
  total: number;
}

export interface MileageRate {
  id: string;
  effectiveFrom: string;
  /** Ten-thousandths per mile. */
  ratePerMile: number;
}

export interface MileageRateInput {
  effectiveFrom: string;
  ratePerMile: number;
}

export interface MileageSettings {
  /** Ten-thousandths per mile; null when not set. */
  billableRatePerMile: number | null;
  billableIncomeAccountId: string | null;
}

export interface MileageReportRow {
  tripId: string;
  tripDate: string;
  purposeType: TripPurposeType;
  purpose: string;
  miles: number;
  ratePerMile: number | null;
  deduction: Cents;
}

export interface MileageReportVehicle {
  vehicleId: string;
  vehicleName: string;
  businessMiles: number;
  personalMiles: number;
  deduction: Cents;
  rows: MileageReportRow[];
}

export interface MileageDeductionReport {
  fromDate: string;
  toDate: string;
  vehicles: MileageReportVehicle[];
  total: { businessMiles: number; personalMiles: number; deduction: Cents };
}

// M7d online payment refunds and processing fees (design/m7d-refunds-fees.md, "API for the web").

/** One online (card or bank) payment that settled into a received payment. Money in integer cents. */
export interface OnlinePayment {
  id: string;
  paymentReceivedId: string | null;
  invoiceId: string | null;
  customerId: string | null;
  /** `succeeded`, `refunding` (a refund in flight), `refunded`, … */
  status: string;
  received: Cents;
  refunded: Cents;
  refundable: Cents;
  refundState: 'none' | 'partial' | 'full';
  fee: Cents | null;
  feeStatus: string | null;
  /** The provider is configured on this server now; false = refunds can't be sent from here. */
  providerEnabled: boolean;
  reviewReason: string | null;
}

export interface OnlineRefund {
  id: string;
  amount: Cents;
  /** `requested | pending | succeeded | failed`. */
  status: string;
  /** Once settled: `void` (payment voided), `document` (refund posted), `none` (nothing posted). */
  kind: string | null;
  reason: string | null;
  reviewReason: string | null;
  source: 'app' | 'provider';
  refundDate: string | null;
  createdAt: string | null;
}

export interface OnlineFee {
  id: string;
  intentId: string;
  feeAccountId: string | null;
  amount: Cents;
  feeDate: string;
  voided: boolean;
  /** Engine datetime `YYYY-MM-DD HH:mm:ss` (M7e). */
  voidedAt: string | null;
  voidReason: string | null;
}

/** M7e: how often a sent invoice's link or portal page was opened (sources summed). Datetimes `YYYY-MM-DD HH:mm:ss`. */
export interface InvoiceView {
  invoiceId: string;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  viewCount: number;
}

export interface OnlineRefundResult {
  payment: OnlinePayment;
  refund: OnlineRefund;
}

// --- M7-3c purchase orders (modules/ob/PurchaseOrders) ---------------------------------------------------------

export type PurchaseOrderStatus = 'open' | 'closed';

/** A saved purchase order line with what has been received against it so far. */
export interface PurchaseOrderLine extends LineTags, BillableTags {
  id: string;
  index: number;
  lineType: 'category' | 'item';
  accountId: string | null;
  itemId: string | null;
  description: string;
  /** Item lines; 1 on category lines. */
  quantity: number;
  /** Decimal rate in currency units (item lines). */
  rate: number;
  amount: Cents;
  receivedQuantity: number;
  receivedAmount: Cents;
  /** Closed by hand (or by the order closing). */
  closed: boolean;
  /** Fully received. */
  received: boolean;
  /** Item lines: quantity still to receive (0 on category lines). */
  remainingQty: number;
  /** Category lines: amount still to receive; item lines: remaining quantity × rate. */
  remainingAmount: Cents;
}

export interface PurchaseOrderSummary {
  id: string;
  poNumber: string;
  vendorId: string;
  vendorName: string;
  poDate: string;
  total: Cents;
  status: PurchaseOrderStatus;
  currencyCode: string;
}

/** A bill or expense that received part of the order. */
export interface PurchaseOrderLinkedDocument {
  documentType: 'bill' | 'expense';
  documentId: string;
  documentNumber: string;
  date: string;
  receivedAmount: Cents;
}

export interface PurchaseOrderDetail extends PurchaseOrderSummary {
  shipToCustomerId: string | null;
  shippingAddress: string;
  shipVia: string;
  vendorMessage: string;
  memo: string;
  closedManually: boolean;
  /** A2 Location (per transaction), read from the lines' tags. */
  locationId: string | null;
  lines: PurchaseOrderLine[];
  linkedDocuments: PurchaseOrderLinkedDocument[];
}

export interface PurchaseOrderLineInput extends LineTags, BillableTags {
  /** Saved line id (edits keep it so receipts stay attached). */
  id?: string;
  lineType: 'category' | 'item';
  accountId?: string;
  amount?: Cents;
  itemId?: string;
  quantity?: number;
  rate?: number;
  description: string;
}

export interface PurchaseOrderInput {
  vendorId: string;
  poDate: string;
  /** Blank lets the engine number it. */
  poNumber: string;
  shipToCustomerId: string | null;
  shippingAddress: string;
  shipVia: string;
  vendorMessage: string;
  memo: string;
  locationId: string | null;
  lines: PurchaseOrderLineInput[];
}

/** One purchase order line received on a bill or expense. Omitted quantity/amount = whatever remains. */
export interface PurchaseOrderReceipt {
  purchaseOrderLineId: string;
  /** Item lines. */
  quantity?: number;
  /** Category lines. */
  amount?: Cents;
}

/** A purchase order a saved bill or expense received ("Linked: PO 1004"). */
export interface LinkedPurchaseOrder {
  id: string;
  poNumber: string;
  status: PurchaseOrderStatus;
}

// --- M8 P1 "Get in": sign-up, password reset, invitations, company setup (design/m8-p1-get-in.md) ---

export interface AuthMeta {
  signupDisabled: boolean;
  /** Sign-up is disabled, but some emails are still let in. The server never says which. */
  signupHasExceptions: boolean;
  googleEnabled: boolean;
  /** The program's display name set by the system admin. */
  appName: string;
}

export interface SignupInput {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}

/** The signed-in user (`GET /api/auth/account`). */
export interface UserAccount {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  verified: boolean;
}

/** How the reader of an invitation link gets in (`accept_mode` of the engine's check). */
export type InviteAcceptMode = 'new_account' | 'join' | 'set_password' | 'confirm_email' | 'contact_admin';

export interface InviteCheck {
  email: string;
  organizationName: string;
  acceptMode: InviteAcceptMode;
}

export interface AcceptInviteInput {
  firstName: string;
  lastName: string;
  password: string;
}

/** The parts of `GET /api/organization/current` the account gate and setup page read. */
export interface OrganizationStatus {
  organizationId: string;
  name: string;
  isReady: boolean;
  isBuildRunning: boolean;
  buildJobId: string | null;
}

/** `POST /api/organization/build` body, in the web app's words. */
export interface BuildOrganizationInput {
  name: string;
  industry?: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** ISO 4217. */
  baseCurrency: string;
  /** IANA zone. */
  timezone: string;
  /** Lower-case month, 'january'..'december'. */
  fiscalYearStart: string;
}

export type BuildJobState = 'waiting' | 'running' | 'completed' | 'failed';

export interface BuildJobStatus {
  id: string;
  state: BuildJobState;
  progress: number;
}

// M8 P6 find and fix transactions (design/m8-p6-find-fix.md): engine search, open/edit/void received and bill
// payments.
export type EngineSearchType =
  | 'customer'
  | 'vendor'
  | 'item'
  | 'account'
  | 'invoice'
  | 'bill'
  | 'estimate'
  | 'receipt'
  | 'payment_received'
  | 'bill_payment'
  | 'expense'
  | 'credit_note'
  | 'manual_journal'
  | 'bank_deposit'
  | 'vendor_credit';

/** One hit from `GET /api/search`, best match first. */
export interface EngineSearchResult {
  type: EngineSearchType;
  id: string;
  title: string;
  subtitle: string;
  amount: Cents | null;
  date: string | null;
  /** Which field matched: name, number, reference, amount, ... */
  matchedOn: string;
}

/**
 * A saved received payment opened for editing. `invoices` is the whole Outstanding transactions grid: the invoices
 * this payment pays (their `balance` includes this payment's part, so it can be re-applied) and the customer's other
 * open invoices.
 */
export interface PaymentDetail {
  id: string;
  paymentNo: string;
  customerId: string;
  customerName: string;
  paymentDate: string;
  amount: Cents;
  referenceNo: string;
  depositAccountId: string;
  memo: string;
  entries: { invoiceId: string; amount: Cents }[];
  invoices: OpenInvoice[];
  voided: boolean;
  /** The void status couldn't be read (403, network): the form opens read-only rather than risk editing a void. */
  voidUnknown?: boolean;
  /** M8-FX slice 3: the stored rate as text ('' when none). */
  exchangeRate?: string;
  /** fx-3b: the payment's currency (engine `currency_code`), when the engine sends it. */
  currency?: string;
  /** fx-3b: the realized exchange gain (+) or loss (−) the payment posted, home currency; null = none. */
  gainLoss?: RealizedGainLoss | null;
}

/** One bill row on a bill payment: `balance` includes what this payment pays on it. */
export interface BillPaymentBillLine {
  id: string;
  billNo: string;
  billDate: string;
  dueDate: string;
  total: Cents;
  balance: Cents;
}

export interface BillPaymentDetail {
  id: string;
  paymentNo: string;
  vendorId: string;
  vendorName: string;
  paymentDate: string;
  paymentAccountId: string;
  memo: string;
  amount: Cents;
  entries: { billId: string; amount: Cents }[];
  bills: BillPaymentBillLine[];
  voided: boolean;
  /** The void status couldn't be read (403, network): the form opens read-only rather than risk editing a void. */
  voidUnknown?: boolean;
  /** fx-3b: the stored rate as text ('' when none), currency and posted gain/loss, as on a received payment. */
  exchangeRate?: string;
  currency?: string;
  gainLoss?: RealizedGainLoss | null;
}

export interface BillPaymentInput {
  vendorId: string;
  paymentAccountId: string;
  paymentDate: string;
  paymentNo: string;
  memo: string;
  entries: { billId: string; amount: Cents }[];
  /** fx-3b: home units per 1 foreign unit (decimal string); only on a foreign vendor's payment. */
  exchangeRate?: string;
}

// --- M8-FX fx-3b: payments in another currency ---------------------------------------------------------------

export type FxPaymentKind = 'receive' | 'pay';

/** One open invoice or bill from `/api/ob/fx/payments/received/open-invoices` or `/paid/open-bills`. */
export interface FxOpenDocument {
  id: string;
  number: string;
  date: string;
  dueDate: string;
  total: Cents;
  /** Open balance in the document's currency. */
  due: Cents;
  currency: string;
  /** Stored rate, canonical text. */
  exchangeRate: string;
  /** Open balance in home currency at the document's rate. */
  dueHome: Cents;
}

/** What a payment would post (`/api/ob/fx/payments/.../preview`); nothing is written. */
export interface FxPaymentPreview {
  exchangeRate: string | null;
  currency: string | null;
  /** Gain (+) or loss (−) in home currency; null = none. */
  gainLoss: RealizedGainLoss | null;
}

/** The payment a preview is asked for: the save input, plus the saved payment's id when editing. */
export type FxPaymentPreviewRequest =
  | { kind: 'receive'; input: PaymentInput; paymentId?: string }
  | { kind: 'pay'; input: BillPaymentInput; paymentId?: string };

// --- M8-FX multi-currency, slice 2 (design/m8-fx-multi-currency.md) -------------------------------------------

/** The company multi-currency switch (`/api/ob/fx/settings`). */
export interface FxSettings {
  enabled: boolean;
  baseCurrency: string;
  /** Foreign contacts or accounts exist (the engine then refuses to turn it off). */
  inUse: boolean;
  /** Slice 3: an exchange-rate feed is configured, so "Get latest rate" is offered. */
  feedConfigured?: boolean;
}

/** A currency the company uses (`/api/currencies`). */
export interface Currency {
  code: string;
  name: string;
  sign: string;
  isHome: boolean;
}

export interface CurrencyInput {
  code: string;
  name: string;
  sign: string;
}

/** A stored exchange rate: home units per one foreign unit, as an exact decimal string. */
export interface ExchangeRate {
  id: string;
  currencyCode: string;
  date: string;
  rate: string;
  source: 'manual' | 'feed';
}

export interface ExchangeRateInput {
  currencyCode: string;
  date: string;
  /** Decimal string, > 0, at most 9 decimals. */
  rate: string;
}
