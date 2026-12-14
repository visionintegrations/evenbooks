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
import { listAccounts, listAccountTypes, listDetailTypes, saveAccount, setAccountActive } from './accounts';
import { dimensions } from './dimensions';
import {
  applyCustomerDeposit,
  customerDepositSettings,
  getCustomerDeposit,
  listCustomerDeposits,
  refundCustomerDeposit,
  saveCustomerDeposit,
  voidCustomerDeposit,
  voidDepositAllocation,
} from './deposits';
import {
  getBill,
  getExpense,
  listBills,
  listExpenses,
  listOpenBills,
  listPurchaseProducts,
  listVendors,
  payBills,
  quickAddVendor,
  saveBill,
  saveExpense,
} from './purchases';
import {
  clearClosingDate,
  getClosingDate,
  getFiscalYear,
  saveClosingDate,
  saveFiscalYearStartMonth,
} from './year-end';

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
  dimensions,
  vendors: listVendors,
  quickAddVendor,
  purchaseProducts: listPurchaseProducts,
  accounts: listAccounts,
  accountTypes: listAccountTypes,
  detailTypes: listDetailTypes,
  saveAccount,
  setAccountActive,
  expenses: listExpenses,
  expense: getExpense,
  saveExpense,
  bills: listBills,
  bill: getBill,
  saveBill,
  openBills: listOpenBills,
  payBills,
  customerDepositSettings,
  customerDeposits: listCustomerDeposits,
  customerDeposit: getCustomerDeposit,
  saveCustomerDeposit,
  applyCustomerDeposit,
  refundCustomerDeposit,
  voidCustomerDeposit,
  voidDepositAllocation,
  fiscalYear: getFiscalYear,
  saveFiscalYearStartMonth,
  closingDate: getClosingDate,
  saveClosingDate,
  clearClosingDate,
};
