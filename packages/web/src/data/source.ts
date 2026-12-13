/**
 * The data-source seam. Demo sessions ("Explore with sample data") read the in-repo fixtures; signed-in sessions
 * read the engine. Every query and mutation goes through `ds()`, which picks at call time.
 */
import { getSession } from '@/lib/auth/session';
import { mockSource } from '@/mocks/api';
import { engineSource } from './engine';
import type {
  Account,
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
}

/** True when the screens read sample data (demo session or signed out). */
export function isSampleData(): boolean {
  return getSession()?.mode !== 'api';
}

export function ds(): DataSource {
  return isSampleData() ? mockSource : engineSource;
}
