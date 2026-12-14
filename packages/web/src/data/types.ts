/**
 * Domain types the screens use. Both data sources (sample fixtures and the engine) return these shapes, so a
 * screen never sees the wire format. Money is integer cents; dates are `YYYY-MM-DD`.
 */
import type { Cents } from '@/lib/money';
import type { PaymentTerm } from '@/lib/terms';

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

export interface InvoiceSummary {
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
}

export interface InvoiceDetail extends InvoiceSummary {
  termId: string | null;
  poNumber: string;
  message: string;
  discount: { kind: 'percent' | 'value'; value: number } | null;
  lines: (InvoiceLineInput & { amount: Cents })[];
  subtotal: Cents;
}

export interface OpenInvoice {
  id: string;
  invoiceNo: string;
  invoiceDate: string;
  dueDate: string;
  total: Cents;
  balance: Cents;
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
}

export interface PaymentSummary {
  id: string;
  paymentNo: string;
  customerId: string;
  paymentDate: string;
  amount: Cents;
}

export interface Capabilities {
  /** A4 customers (payment terms, sub-customers, tax exempt, credit limit) installed and reachable. */
  customerProfiles: boolean;
  /** A4 answered with a server error: profile data can't be read or saved right now. */
  customerProfilesUnavailable: boolean;
}

/** Totals the engine reports, to warn when a list shows only the first page. */
export interface ListTotals {
  customers: number;
  invoices: number;
  payments: number;
}

/** Rows a list screen loads (no server paging yet). */
export const LIST_LIMIT = 1000;

// ---------------------------------------------------------------------------------------------------------------
// Expenses, bills and the chart of accounts (M3 slice 2, docs/evenbooks/design/m3-expenses-bills-coa.md)
// ---------------------------------------------------------------------------------------------------------------

export interface Vendor {
  id: string;
  displayName: string;
  company?: string;
  email?: string;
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

export interface CategoryLineInput extends LineTags {
  accountId: string;
  description: string;
  amount: Cents;
}

export interface ItemLineInput extends LineTags {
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
}

export interface BillSummary {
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
}

export interface BillPaymentLine {
  billId: string;
  vendorId: string;
  amount: Cents;
}

export interface PayBillsInput {
  paymentAccountId: string;
  paymentDate: string;
  payments: BillPaymentLine[];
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
  | { txnType: 'bill'; input: BillInput };

/** A transaction created from a template ("Use" or "Run now"). */
export interface RecurringResult {
  txnType: RecurringTxnType;
  txnId: string;
  date: string;
}
