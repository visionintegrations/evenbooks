/**
 * The data-source seam. Demo sessions ("Explore with sample data") read the in-repo fixtures; signed-in sessions
 * read the engine. Every query and mutation goes through `ds()`, which picks at call time.
 */
import { getSession } from '@/lib/auth/session';
import { mockSource } from '@/mocks/api';
import { engineSource } from './engine';
import type {
  Account,
  ApplyDepositInput,
  CustomerDeposit,
  CustomerDepositInput,
  RefundDepositInput,
  AccountInput,
  AccountTypeInfo,
  BillDetail,
  BillInput,
  BillSummary,
  DetailType,
  Dimensions,
  ExpenseDetail,
  ExpenseInput,
  ExpenseSummary,
  PayBillsInput,
  PayBillsResult,
  PurchaseProduct,
  Vendor,
  Capabilities,
  ClosingDateInput,
  ClosingDateSettings,
  FiscalYearSettings,
  Customer,
  CustomerDetail,
  CustomerInput,
  DepositAccount,
  InvoiceDetail,
  InvoiceInput,
  InvoiceSummary,
  ListTotals,
  OpenInvoice,
  PaymentInput,
  PaymentSummary,
  PaymentTerm,
  Product,
  TaxRate,
  RecurringResult,
  RecurringScheduleInput,
  RecurringSource,
  RecurringTemplate,
} from './types';

export interface DataSource {
  capabilities(): Promise<Capabilities>;
  /** Company base currency (new customers default to it). */
  baseCurrency(): Promise<string>;
  customers(opts?: { includeInactive?: boolean }): Promise<Customer[]>;
  customer(id: string): Promise<CustomerDetail>;
  /**
   * Saves the customer, then its A4 profile when `saveProfile` is true (the form showed the profile fields).
   * A failed profile save throws `ProfileSaveError` carrying the customer id.
   */
  saveCustomer(
    id: string | null,
    input: CustomerInput,
    opts: { saveProfile: boolean },
  ): Promise<{ id: string }>;
  listTotals(): Promise<ListTotals>;
  setCustomerActive(id: string, active: boolean): Promise<void>;
  paymentTerms(): Promise<PaymentTerm[]>;
  products(): Promise<Product[]>;
  taxRates(): Promise<TaxRate[]>;
  invoices(opts?: { customerId?: string }): Promise<InvoiceSummary[]>;
  invoice(id: string): Promise<InvoiceDetail>;
  saveInvoice(id: string | null, input: InvoiceInput): Promise<{ id: string; invoiceNo: string }>;
  /** Suggested next number; '' when the engine numbers invoices itself. */
  nextInvoiceNumber(): Promise<string>;
  openInvoices(customerId: string): Promise<OpenInvoice[]>;
  depositAccounts(): Promise<DepositAccount[]>;
  payments(opts?: { customerId?: string }): Promise<PaymentSummary[]>;
  savePayment(input: PaymentInput): Promise<{ id: string; paymentNo: string }>;

  // Expenses, bills and the chart of accounts (design/m3-expenses-bills-coa.md).
  /** A2 Class / Location settings and options; both off when A2 is not installed. */
  dimensions(): Promise<Dimensions>;
  vendors(): Promise<Vendor[]>;
  quickAddVendor(displayName: string): Promise<Vendor>;
  purchaseProducts(): Promise<PurchaseProduct[]>;
  /** Every account, active and inactive. */
  accounts(): Promise<Account[]>;
  accountTypes(): Promise<AccountTypeInfo[]>;
  /** A3 detail types; null when A3 is not installed. */
  detailTypes(): Promise<DetailType[] | null>;
  saveAccount(id: string | null, input: AccountInput): Promise<{ id: string }>;
  setAccountActive(id: string, active: boolean): Promise<void>;
  expenses(): Promise<ExpenseSummary[]>;
  expense(id: string): Promise<ExpenseDetail>;
  saveExpense(id: string | null, input: ExpenseInput): Promise<{ id: string }>;
  bills(): Promise<BillSummary[]>;
  bill(id: string): Promise<BillDetail>;
  saveBill(id: string | null, input: BillInput): Promise<{ id: string; billNo: string }>;
  openBills(): Promise<BillSummary[]>;
  /** One bill payment per vendor; see `PayBillsResult`. */
  payBills(input: PayBillsInput): Promise<PayBillsResult>;

  // B1 customer deposits / retainers (design/b1-deposits-retainers.md).
  /** The default Customer Deposits liability account; null until the first deposit creates it. */
  customerDepositSettings(): Promise<{ liabilityAccountId: string | null }>;
  customerDeposits(opts?: { customerId?: string; onlyOpen?: boolean }): Promise<CustomerDeposit[]>;
  customerDeposit(id: string): Promise<CustomerDeposit>;
  saveCustomerDeposit(input: CustomerDepositInput): Promise<CustomerDeposit>;
  applyCustomerDeposit(id: string, input: ApplyDepositInput): Promise<CustomerDeposit>;
  refundCustomerDeposit(id: string, input: RefundDepositInput): Promise<CustomerDeposit>;
  voidCustomerDeposit(id: string): Promise<CustomerDeposit>;
  /** Voids one application (the amount goes back to the invoice) or refund. */
  voidDepositAllocation(id: string): Promise<CustomerDeposit>;
  // Fiscal year and Close the books (design/b4-year-end-close.md).
  fiscalYear(): Promise<FiscalYearSettings>;
  saveFiscalYearStartMonth(startMonth: number): Promise<FiscalYearSettings>;
  closingDate(): Promise<ClosingDateSettings>;
  saveClosingDate(input: ClosingDateInput): Promise<ClosingDateSettings>;
  clearClosingDate(): Promise<ClosingDateSettings>;
  // Recurring transactions (design/b4-recurring.md).
  recurringTemplates(): Promise<RecurringTemplate[]>;
  /** Reminder templates whose remind date has come. */
  recurringReminders(): Promise<RecurringTemplate[]>;
  /** "Make recurring": the form's transaction plus the schedule header. */
  createRecurring(source: RecurringSource, schedule: RecurringScheduleInput): Promise<{ id: string }>;
  updateRecurringSchedule(id: string, schedule: RecurringScheduleInput): Promise<void>;
  setRecurringPaused(id: string, paused: boolean): Promise<void>;
  deleteRecurring(id: string): Promise<void>;
  /** "Use": one transaction now, dated today; the schedule is unchanged. */
  useRecurring(id: string): Promise<RecurringResult>;
  /** "Run now": the next scheduled occurrence, created early; the schedule advances. */
  runRecurring(id: string): Promise<RecurringResult>;
}

/** True when the screens read sample data (demo session or signed out). */
export function isSampleData(): boolean {
  return getSession()?.mode !== 'api';
}

export function ds(): DataSource {
  return isSampleData() ? mockSource : engineSource;
}
