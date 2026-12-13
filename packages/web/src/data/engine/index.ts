/** The engine data source: every screen call mapped to `packages/server` endpoints. */
import type { DataSource } from '../source';
import { capabilities, paymentTerms } from './capabilities';
import { baseCurrency, listDepositAccounts, listProducts, listTaxRates } from './catalog';
import { getCustomer, listCustomers, listTotals, saveCustomer, setCustomerActive } from './customers';
import {
  getInvoice,
  listInvoices,
  listOpenInvoices,
  listPayments,
  saveInvoice,
  savePayment,
} from './invoices';

export const engineSource: DataSource = {
  capabilities,
  baseCurrency,
  customers: () => listCustomers(),
  customer: getCustomer,
  saveCustomer,
  setCustomerActive,
  listTotals,
  paymentTerms,
  products: listProducts,
  taxRates: listTaxRates,
  invoices: listInvoices,
  invoice: getInvoice,
  saveInvoice,
  // The engine auto-numbers when the field is left blank.
  nextInvoiceNumber: async () => '',
  openInvoices: listOpenInvoices,
  depositAccounts: listDepositAccounts,
  payments: listPayments,
  savePayment,
};
