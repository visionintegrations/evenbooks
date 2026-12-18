import { queryOptions } from '@tanstack/react-query';
import { mockApi } from '@/mocks/api';
import { ds, isSampleData } from './source';
import { loadHome } from './home';
import { tieOutApi } from './engine/tieOut';
import type { LiabilityQuery, TimeActivityQuery, TripQuery, WorkerType } from './types';
import type { ReportParams } from './engine/reports';

/**
 * Query definitions shared by the screens. Customers, invoices and payments read `ds()` (sample fixtures for demo
 * sessions, the engine for signed-in sessions). Dashboard, banking and reports are still sample-only.
 * The cache is cleared when the session changes (see main.tsx), so keys need no session part.
 */
export const q = {
  organizations: () =>
    queryOptions({ queryKey: ['organizations'], queryFn: mockApi.organizations, staleTime: Infinity }),
  notifications: () =>
    queryOptions({
      queryKey: ['notifications'],
      // The engine has no notification feed yet: a signed-in company shows none, never the sample ones.
      queryFn: () => (isSampleData() ? mockApi.notifications() : Promise.resolve([])),
    }),
  // Short stale time: a server-error answer ("unavailable") must not stick for the session.
  /** The role (lib/permissions.ts `useCan`); cleared with the rest of the cache when the session changes. */
  abilities: () =>
    queryOptions({ queryKey: ['abilities'], queryFn: () => ds().abilities(), staleTime: 5 * 60_000 }),
  capabilities: () =>
    queryOptions({ queryKey: ['capabilities'], queryFn: () => ds().capabilities(), staleTime: 30_000 }),
  listTotals: () => queryOptions({ queryKey: ['list-totals'], queryFn: () => ds().listTotals() }),
  baseCurrency: () =>
    queryOptions({ queryKey: ['base-currency'], queryFn: () => ds().baseCurrency(), staleTime: Infinity }),
  customers: () => queryOptions({ queryKey: ['customers'], queryFn: () => ds().customers() }),
  customer: (id: string) => queryOptions({ queryKey: ['customers', id], queryFn: () => ds().customer(id) }),
  paymentTerms: () =>
    queryOptions({ queryKey: ['payment-terms'], queryFn: () => ds().paymentTerms(), staleTime: 5 * 60_000 }),
  products: () =>
    queryOptions({ queryKey: ['products'], queryFn: () => ds().products(), staleTime: 5 * 60_000 }),
  taxRates: () =>
    queryOptions({ queryKey: ['tax-rates'], queryFn: () => ds().taxRates(), staleTime: 5 * 60_000 }),
  invoices: (customerId?: string) =>
    queryOptions({
      queryKey: ['invoices', 'list', customerId ?? 'all'],
      queryFn: () => ds().invoices({ customerId }),
    }),
  /** Every invoice (all pages), for figures that must count them all. */
  allInvoices: () =>
    queryOptions({ queryKey: ['invoices', 'list', 'every'], queryFn: () => ds().invoices({ all: true }) }),
  invoice: (id: string) =>
    queryOptions({ queryKey: ['invoices', 'one', id], queryFn: () => ds().invoice(id) }),
  openInvoices: (customerId: string) =>
    queryOptions({
      queryKey: ['invoices', 'open', customerId],
      queryFn: () => ds().openInvoices(customerId),
      enabled: Boolean(customerId),
    }),
  depositAccounts: () =>
    queryOptions({
      queryKey: ['deposit-accounts'],
      queryFn: () => ds().depositAccounts(),
      staleTime: 5 * 60_000,
    }),
  payments: (customerId?: string) =>
    queryOptions({
      queryKey: ['payments', customerId ?? 'all'],
      queryFn: () => ds().payments({ customerId }),
    }),
  /** M7d: online payments that can still be refunded, keyed by received payment in `onlineByPayment`. */
  onlinePayments: () =>
    queryOptions({ queryKey: ['online-payments', 'refundable'], queryFn: () => ds().onlinePayments() }),
  onlineRefunds: (id: string) =>
    queryOptions({ queryKey: ['online-payments', 'refunds', id], queryFn: () => ds().onlineRefunds(id) }),
  onlineFees: (id: string) =>
    queryOptions({ queryKey: ['online-payments', 'fees', id], queryFn: () => ds().onlineFees(id) }),
  /** M7e: online payments with a fee document (refunded or not), for the Processing fee row action. */
  onlineFeePayments: () =>
    queryOptions({ queryKey: ['online-payments', 'with-fee'], queryFn: () => ds().onlineFeePayments() }),
  /** M7e: views of one page of invoices (sources summed). */
  invoiceViews: (ids: string[]) =>
    queryOptions({
      queryKey: ['invoices', 'views', ids.join(',')],
      queryFn: () => ds().invoiceViews(ids),
      enabled: ids.length > 0,
      staleTime: 30_000,
    }),
  dimensions: () =>
    queryOptions({ queryKey: ['dimensions'], queryFn: () => ds().dimensions(), staleTime: 60_000 }),
  vendors: () => queryOptions({ queryKey: ['vendors'], queryFn: () => ds().vendors() }),
  purchaseProducts: () =>
    queryOptions({
      queryKey: ['purchase-products'],
      queryFn: () => ds().purchaseProducts(),
      staleTime: 5 * 60_000,
    }),
  accounts: () => queryOptions({ queryKey: ['accounts'], queryFn: () => ds().accounts() }),
  accountTypes: () =>
    queryOptions({ queryKey: ['account-types'], queryFn: () => ds().accountTypes(), staleTime: Infinity }),
  detailTypes: () =>
    queryOptions({ queryKey: ['detail-types'], queryFn: () => ds().detailTypes(), staleTime: Infinity }),
  expenses: () => queryOptions({ queryKey: ['expenses', 'list'], queryFn: () => ds().expenses() }),
  expense: (id: string) =>
    queryOptions({ queryKey: ['expenses', 'one', id], queryFn: () => ds().expense(id) }),
  bills: () => queryOptions({ queryKey: ['bills', 'list'], queryFn: () => ds().bills() }),
  bill: (id: string) => queryOptions({ queryKey: ['bills', 'one', id], queryFn: () => ds().bill(id) }),
  openBills: () => queryOptions({ queryKey: ['bills', 'open'], queryFn: () => ds().openBills() }),
  customerDepositSettings: () =>
    queryOptions({
      queryKey: ['customer-deposits', 'settings'],
      queryFn: () => ds().customerDepositSettings(),
      staleTime: 60_000,
    }),
  customerDeposits: (opts: { customerId?: string; onlyOpen?: boolean } = {}) =>
    queryOptions({
      queryKey: ['customer-deposits', 'list', opts.customerId ?? 'all', Boolean(opts.onlyOpen)],
      queryFn: () => ds().customerDeposits(opts),
    }),
  recurring: () =>
    queryOptions({ queryKey: ['recurring', 'list'], queryFn: () => ds().recurringTemplates() }),
  recurringReminders: () =>
    queryOptions({ queryKey: ['recurring', 'reminders'], queryFn: () => ds().recurringReminders() }),
  items: () => queryOptions({ queryKey: ['items'], queryFn: () => ds().items() }),
  allVendors: () => queryOptions({ queryKey: ['vendors', 'all'], queryFn: () => ds().allVendors() }),
  vendor: (id: string) => queryOptions({ queryKey: ['vendors', 'one', id], queryFn: () => ds().vendor(id) }),
  billPayments: () => queryOptions({ queryKey: ['bill-payments'], queryFn: () => ds().billPayments() }),
  journals: () => queryOptions({ queryKey: ['journals', 'list'], queryFn: () => ds().journals() }),
  journal: (id: string) =>
    queryOptions({ queryKey: ['journals', 'one', id], queryFn: () => ds().journal(id) }),
  nextJournalNumber: () =>
    queryOptions({ queryKey: ['journals', 'next-number'], queryFn: () => ds().nextJournalNumber() }),
  companySettings: () =>
    queryOptions({ queryKey: ['settings', 'company'], queryFn: () => ds().companySettings() }),
  preferences: () =>
    queryOptions({ queryKey: ['settings', 'preferences'], queryFn: () => ds().preferences() }),
  dimensionSettings: () =>
    queryOptions({ queryKey: ['settings', 'dimensions'], queryFn: () => ds().dimensionSettings() }),
  dashboard: () => queryOptions({ queryKey: ['dashboard'], queryFn: loadHome }),
  bankAccounts: () => queryOptions({ queryKey: ['bank-accounts'], queryFn: mockApi.bankAccounts }),
  feed: (accountId: string) =>
    queryOptions({ queryKey: ['bank-feed', accountId], queryFn: () => mockApi.feed(accountId) }),
  billableSettings: () =>
    queryOptions({ queryKey: ['settings', 'billable'], queryFn: () => ds().billableSettings() }),
  unbilledCharges: (customerId: string) =>
    queryOptions({
      queryKey: ['billable-charges', 'unbilled', customerId],
      queryFn: () => ds().billableCharges({ customerId, status: 'unbilled' }),
    }),
  purchaseOrdersEnabled: () =>
    queryOptions({
      queryKey: ['purchase-orders', 'enabled'],
      queryFn: () => ds().purchaseOrdersEnabled(),
      staleTime: 60_000,
    }),
  purchaseOrders: (opts: { vendorId?: string; status?: 'open' | 'closed' } = {}) =>
    queryOptions({
      queryKey: ['purchase-orders', 'list', opts.vendorId ?? 'all', opts.status ?? 'all'],
      queryFn: () => ds().purchaseOrders(opts),
    }),
  purchaseOrder: (id: string) =>
    queryOptions({ queryKey: ['purchase-orders', 'one', id], queryFn: () => ds().purchaseOrder(id) }),
  linkedPurchaseOrders: (documentType: 'bill' | 'expense', id: string) =>
    queryOptions({
      queryKey: ['purchase-orders', 'linked', documentType, id],
      queryFn: () => ds().linkedPurchaseOrders(documentType, id),
    }),
  fiscalYear: () => queryOptions({ queryKey: ['settings', 'fiscal-year'], queryFn: () => ds().fiscalYear() }),
  closingDate: () =>
    queryOptions({ queryKey: ['settings', 'closing-date'], queryFn: () => ds().closingDate() }),
  taxAgencies: () => queryOptions({ queryKey: ['sales-tax', 'agencies'], queryFn: () => ds().taxAgencies() }),
  taxPeriods: (agencyId: string) =>
    queryOptions({
      queryKey: ['sales-tax', 'periods', agencyId],
      queryFn: () => ds().taxPeriods(agencyId),
      enabled: Boolean(agencyId),
    }),
  salesTaxRates: () =>
    queryOptions({ queryKey: ['sales-tax', 'rates'], queryFn: () => ds().salesTaxRates() }),
  salesTaxLiability: (query: LiabilityQuery) =>
    queryOptions({
      queryKey: [
        'sales-tax',
        'liability',
        query.fromDate ?? '',
        query.toDate ?? '',
        query.basis ?? 'accrual',
      ],
      queryFn: () => ds().salesTaxLiability(query),
    }),
  taxPayments: () => queryOptions({ queryKey: ['sales-tax', 'payments'], queryFn: () => ds().taxPayments() }),
  report: (key: string, title: string, params: ReportParams) =>
    queryOptions({
      queryKey: ['reports', 'run', key, params],
      queryFn: () => ds().report(key, title, params),
    }),
  savedReports: () => queryOptions({ queryKey: ['reports', 'saved'], queryFn: () => ds().savedReports() }),
  // M7.4c budgets. Saving a grid invalidates ['budgets'] and ['reports'].
  budgets: () => queryOptions({ queryKey: ['budgets', 'list'], queryFn: () => ds().budgets() }),
  budgetGrid: (id: string, subdivisionId: string | null) =>
    queryOptions({
      queryKey: ['budgets', 'grid', id, subdivisionId ?? 'default'],
      queryFn: () => ds().budgetGrid(id, subdivisionId),
      // The grid holds unsaved edits locally: never refetch underneath them.
      staleTime: Infinity,
      refetchOnWindowFocus: false,
    }),
  profitAndLoss: () =>
    queryOptions({ queryKey: ['reports', 'profit-and-loss'], queryFn: mockApi.profitAndLoss }),
  // M3 tie-out: engine-only (no sample data), so these call the engine client directly. Screens enable them
  // for signed-in sessions only.
  tieOutContext: () =>
    queryOptions({ queryKey: ['tie-out', 'context'], queryFn: tieOutApi.context, staleTime: 60_000 }),
  tieOutRuns: (page = 1) =>
    queryOptions({ queryKey: ['tie-out', 'runs', page], queryFn: () => tieOutApi.runs({ page }) }),
  tieOutRun: (id: string) =>
    queryOptions({ queryKey: ['tie-out', 'run', id], queryFn: () => tieOutApi.run(id) }),
  // M7.2 projects, time and labor cost (design/m7-projects-time-web.md).
  projects: () => queryOptions({ queryKey: ['projects', 'list'], queryFn: () => ds().projects() }),
  project: (id: string) =>
    queryOptions({ queryKey: ['projects', 'one', id], queryFn: () => ds().project(id) }),
  projectSummary: (id: string) =>
    queryOptions({ queryKey: ['projects', 'summary', id], queryFn: () => ds().projectSummary(id) }),
  projectTransactions: (id: string) =>
    queryOptions({ queryKey: ['projects', 'transactions', id], queryFn: () => ds().projectTransactions(id) }),
  projectProfitability: () =>
    queryOptions({ queryKey: ['projects', 'profitability'], queryFn: () => ds().projectProfitability() }),
  projectTimeReport: (id: string) =>
    queryOptions({ queryKey: ['projects', 'time-report', id], queryFn: () => ds().projectTimeReport(id) }),
  projectSettings: () =>
    queryOptions({
      queryKey: ['projects', 'settings'],
      queryFn: () => ds().projectSettings(),
      staleTime: 5 * 60_000,
    }),
  employees: () => queryOptions({ queryKey: ['employees'], queryFn: () => ds().employees() }),
  costRates: (workerType: WorkerType, workerId: string) =>
    queryOptions({
      queryKey: ['employees', 'cost-rates', workerType, workerId],
      queryFn: () => ds().costRates(workerType, workerId),
    }),
  timeActivities: (query: TimeActivityQuery = {}) =>
    queryOptions({ queryKey: ['time', 'list', query], queryFn: () => ds().timeActivities(query) }),
  timeActivity: (id: string) =>
    queryOptions({ queryKey: ['time', 'one', id], queryFn: () => ds().timeActivity(id) }),
  timesheet: (workerType: WorkerType, workerId: string, weekOf: string) =>
    queryOptions({
      queryKey: ['time', 'timesheet', workerType, workerId, weekOf],
      queryFn: () => ds().timesheet(workerType, workerId, weekOf),
      enabled: Boolean(workerId),
    }),
};

/** Keys every money-moving save invalidates (balances, open invoices, lists). */
export const SALES_KEYS = [
  ['customers'],
  ['invoices'],
  ['payments'],
  ['list-totals'],
  ['billable-charges'],
] as const;

/** Keys an online refund invalidates (invoice balances reopen, the refundable list changes). */
export const ONLINE_REFUND_KEYS = [...SALES_KEYS, ['online-payments'], ['accounts']] as const;

/** Keys every customer deposit save invalidates (deposits, invoice balances, account balances). */
export const DEPOSIT_KEYS = [...SALES_KEYS, ['customer-deposits'], ['accounts']] as const;

/** Keys every purchase-side save invalidates (account balances, vendor balances, lists). */
export const PURCHASE_KEYS = [
  ['expenses'],
  ['bills'],
  ['accounts'],
  ['vendors'],
  ['deposit-accounts'],
  ['bill-payments'],
  ['billable-charges'],
  ['purchase-orders'],
] as const;

/** Keys a product/service save invalidates (the pickers on every form read them). */
export const ITEM_KEYS = [['items'], ['products'], ['purchase-products']] as const;

/** Keys a journal entry save invalidates (it can move any account and A/R or A/P). */
export const JOURNAL_KEYS = [
  ['journals'],
  ['accounts'],
  ['customers'],
  ['vendors'],
  ['invoices'],
  ['bills'],
  ['deposit-accounts'],
] as const;

/** Keys every sales tax save invalidates (periods, liability, payments; payments also move bank balances). */
export const SALES_TAX_KEYS = [['sales-tax'], ['accounts']] as const;

/** M7-3d mileage queries (design/m7-po-1099-mileage.md). Every mileage save invalidates `['mileage']`. */
export const mileageQ = {
  vehicles: () => queryOptions({ queryKey: ['mileage', 'vehicles'], queryFn: () => ds().vehicles() }),
  trips: (query: TripQuery = {}) =>
    queryOptions({ queryKey: ['mileage', 'trips', query], queryFn: () => ds().trips(query) }),
  trip: (id: string) => queryOptions({ queryKey: ['mileage', 'trip', id], queryFn: () => ds().trip(id) }),
  rates: () => queryOptions({ queryKey: ['mileage', 'rates'], queryFn: () => ds().mileageRates() }),
  settings: () => queryOptions({ queryKey: ['mileage', 'settings'], queryFn: () => ds().mileageSettings() }),
  deduction: (from: string, to: string, vehicleId?: string) =>
    queryOptions({
      queryKey: ['mileage', 'deduction', from, to, vehicleId ?? ''],
      queryFn: () => ds().mileageDeduction({ from, to, vehicleId }),
      enabled: Boolean(from && to),
    }),
};

/** Keys a project or time save invalidates (lists, summaries, profitability, timesheets). */
export const PROJECT_KEYS = [['projects'], ['time'], ['employees']] as const;

/** M8-FX (design/m8-fx-multi-currency.md), defined in `fx-queries.ts` so shared form pieces can use it alone. */
export { fxQ } from './fx-queries';
