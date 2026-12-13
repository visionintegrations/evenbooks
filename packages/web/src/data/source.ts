/**
 * The data-source seam. Demo sessions ("Explore with sample data") read the in-repo fixtures; signed-in sessions
 * read the engine. Every query and mutation goes through `ds()`, which picks at call time.
 */
import { getSession } from '@/lib/auth/session';
import { mockSource } from '@/mocks/api';
import { engineSource } from './engine';
import type {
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
}

/** True when the screens read sample data (demo session or signed out). */
export function isSampleData(): boolean {
  return getSession()?.mode !== 'api';
}

export function ds(): DataSource {
  return isSampleData() ? mockSource : engineSource;
}
