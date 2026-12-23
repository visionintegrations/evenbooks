/**
 * The data-source seam. Demo sessions ("Explore with sample data") read the in-repo fixtures; signed-in sessions
 * read the engine. Every query and mutation goes through `ds()`, which picks at call time.
 */
import type { RealizedGainLoss } from '@/lib/fx';
import { getSession } from '@/lib/auth/session';
import { mockSource } from '@/mocks/api';
import type { Ability } from '@/lib/permissions';
import { engineSource } from './engine';
import type { ReportParams } from './engine/reports';
import type { ReportTable } from '@/features/reports/report-model';
import type {
  Account,
  Currency,
  CurrencyInput,
  ExchangeRate,
  ExchangeRateInput,
  FxSettings,
  FxOpenDocument,
  FxPaymentKind,
  FxPaymentPreview,
  FxPaymentPreviewRequest,
  ApplyDepositInput,
  CustomerDeposit,
  CustomerDepositInput,
  RefundDepositInput,
  AccountInput,
  AccountTypeInfo,
  BillableCharge,
  BillableSettings,
  OnlineFee,
  InvoiceView,
  OnlinePayment,
  OnlineRefund,
  OnlineRefundResult,
  BillDetail,
  BillPaymentSummary,
  CompanySettings,
  CompanySettingsInput,
  DimensionSettings,
  Item,
  ItemInput,
  JournalDetail,
  JournalInput,
  JournalSummary,
  Preferences,
  VendorDetail,
  VendorInput,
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
  InvoiceWriteOffInput,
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
  CombinedRateInput,
  LiabilityQuery,
  LiabilityReport,
  SalesTaxRate,
  TaxAdjustmentInput,
  TaxAgency,
  TaxAgencyInput,
  TaxPaymentDoc,
  TaxPaymentInput,
  TaxPeriods,
  SavedReport,
  SavedReportInput,
  TaxFormAccountBox,
  TaxFormBoxes,
  Vendor1099Detail,
  Vendor1099Summary,
  VendorTaxProfile,
  VendorTaxProfileInput,
  CostRate,
  Employee,
  EmployeeInput,
  Project,
  ProjectInput,
  ProjectProfitability,
  ProjectSettings,
  ProjectStatus,
  ProjectSummary,
  TimeActivity,
  TimeActivityInput,
  TimeActivityList,
  TimeActivityQuery,
  TimeReportGroup,
  Timesheet,
  TimesheetInput,
  WorkerType,
  Budget,
  BudgetCellChange,
  BudgetGrid,
  BudgetInput,
  BudgetUpdate,
  MileageDeductionReport,
  MileageRate,
  MileageRateInput,
  MileageSettings,
  Trip,
  TripInput,
  TripList,
  TripQuery,
  Vehicle,
  VehicleInput,
  LinkedPurchaseOrder,
  PurchaseOrderDetail,
  PurchaseOrderInput,
  PurchaseOrderStatus,
  BillPaymentDetail,
  BillPaymentInput,
  EngineSearchResult,
  PaymentDetail,
} from './types';

export interface DataSource {
  capabilities(): Promise<Capabilities>;
  /** The user's role abilities; null when they can't be read (screens then show everything; the engine checks). */
  abilities(): Promise<Ability[] | null>;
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
  /** `all`: every invoice, not only the first page (the engine pages its list). */
  invoices(opts?: { customerId?: string; all?: boolean }): Promise<InvoiceSummary[]>;
  invoice(id: string): Promise<InvoiceDetail>;
  saveInvoice(id: string | null, input: InvoiceInput): Promise<{ id: string; invoiceNo: string }>;
  openInvoices(customerId: string): Promise<OpenInvoice[]>;
  depositAccounts(): Promise<DepositAccount[]>;
  payments(opts?: { customerId?: string }): Promise<PaymentSummary[]>;
  /** `gainLoss`: the realized exchange gain/loss, only when the engine reports one (M8-FX slice 3). */
  savePayment(input: PaymentInput): Promise<{ id: string; paymentNo: string; gainLoss?: RealizedGainLoss }>;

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
  // Products and services, vendors, journal entries, lists and settings (design/m3-slice3.md).
  /** Every item, active and inactive. */
  items(): Promise<Item[]>;
  saveItem(id: string | null, input: ItemInput): Promise<{ id: string }>;
  setItemActive(id: string, active: boolean): Promise<void>;
  /** Every vendor, active and inactive (`vendors()` is the active ones for pickers). */
  allVendors(): Promise<Vendor[]>;
  vendor(id: string): Promise<VendorDetail>;
  saveVendor(id: string | null, input: VendorInput): Promise<{ id: string }>;
  setVendorActive(id: string, active: boolean): Promise<void>;
  billPayments(): Promise<BillPaymentSummary[]>;
  journals(): Promise<JournalSummary[]>;
  journal(id: string): Promise<JournalDetail>;
  saveJournal(id: string | null, input: JournalInput): Promise<{ id: string; journalNo: string }>;
  /** Suggested Journal no. for a new entry. */
  nextJournalNumber(): Promise<string>;
  companySettings(): Promise<CompanySettings>;
  saveCompanySettings(input: CompanySettingsInput): Promise<void>;
  preferences(): Promise<Preferences>;
  savePreferences(patch: Partial<Preferences>): Promise<void>;
  /** A4 preferred invoice terms; null clears it. */
  setDefaultTerm(termId: string | null): Promise<void>;
  /** A2 categories settings; null when A2 is not installed. */
  dimensionSettings(): Promise<DimensionSettings | null>;
  saveDimensionSettings(s: DimensionSettings): Promise<void>;

  // C2 sales tax (design/c2-sales-tax-web.md).
  taxAgencies(): Promise<TaxAgency[]>;
  saveTaxAgency(id: string | null, input: TaxAgencyInput): Promise<{ id: string }>;
  taxPeriods(agencyId: string): Promise<TaxPeriods>;
  fileTaxReturn(agencyId: string, periodStart: string): Promise<void>;
  unfileTaxReturn(agencyId: string, periodStart: string): Promise<void>;
  salesTaxRates(): Promise<SalesTaxRate[]>;
  assignRateAgency(taxRateId: string, agencyId: string | null): Promise<void>;
  saveCombinedRate(id: string | null, input: CombinedRateInput): Promise<void>;
  salesTaxLiability(query?: LiabilityQuery): Promise<LiabilityReport>;
  taxPayments(opts?: { agencyId?: string }): Promise<TaxPaymentDoc[]>;
  recordTaxPayment(input: TaxPaymentInput): Promise<{ id: string }>;
  recordTaxAdjustment(input: TaxAdjustmentInput): Promise<{ id: string }>;
  /** Voids a payment or an adjustment (the engine reverses its entry). */
  voidTaxPayment(id: string, reason: string): Promise<void>;
  // Reports (design/c3-reports.md).
  /** Runs a catalogue report; `title` is the catalogue name. */
  report(key: string, title: string, params: ReportParams): Promise<ReportTable>;
  /** Saved (custom) reports, shared across the company. */
  savedReports(): Promise<SavedReport[]>;
  saveReport(id: string | null, input: SavedReportInput): Promise<{ id: string }>;
  deleteReport(id: string): Promise<void>;
  // 1099 tracking (design/m7-po-1099-mileage.md, M7-3a). Null answers mean the engine has no 1099 module.
  vendorTaxProfile(vendorId: string): Promise<VendorTaxProfile | null>;
  saveVendorTaxProfile(vendorId: string, input: VendorTaxProfileInput): Promise<VendorTaxProfile>;
  taxFormBoxes(year: number): Promise<TaxFormBoxes | null>;
  taxFormAccountBoxes(): Promise<TaxFormAccountBox[]>;
  saveTaxFormAccountBoxes(mappings: TaxFormAccountBox[]): Promise<TaxFormAccountBox[]>;
  vendor1099Summary(year: number, include: 'above_threshold' | 'all'): Promise<Vendor1099Summary>;
  vendor1099Detail(year: number, vendorId?: string): Promise<Vendor1099Detail>;
  export1099Csv(
    year: number,
    include: 'above_threshold' | 'all',
    fullTaxIds: boolean,
  ): Promise<{ blob: Blob; fileName: string }>;

  // M7.2 projects, time and labor cost (design/m7-projects-time-web.md).
  /** Every project, all statuses. */
  projects(opts?: { customerId?: string }): Promise<Project[]>;
  project(id: string): Promise<Project>;
  saveProject(id: string | null, input: ProjectInput): Promise<{ id: string }>;
  setProjectStatus(id: string, status: ProjectStatus): Promise<void>;
  /** Refused by the engine when the project has transactions or time. */
  deleteProject(id: string): Promise<void>;
  /** Accrual basis; cost fields are undefined when the role can't view costs. */
  projectSummary(id: string): Promise<ProjectSummary>;
  /** Ledger lines tagged with the project (transaction list report). */
  projectTransactions(id: string): Promise<ReportTable>;
  /** Every project's income, costs and profit (needs Project view-costs). */
  projectProfitability(): Promise<ProjectProfitability>;
  projectSettings(): Promise<ProjectSettings>;
  /** Every employee, active and inactive. */
  employees(): Promise<Employee[]>;
  saveEmployee(id: string | null, input: EmployeeInput): Promise<{ id: string }>;
  setEmployeeActive(id: string, active: boolean): Promise<void>;
  costRates(workerType: WorkerType, workerId: string): Promise<CostRate[]>;
  /** Replaces the worker's effective-dated cost rates (employees only). */
  saveCostRates(workerType: WorkerType, workerId: string, rates: CostRate[]): Promise<void>;
  timeActivities(query?: TimeActivityQuery): Promise<TimeActivityList>;
  timeActivity(id: string): Promise<TimeActivity>;
  saveTimeActivity(id: string | null, input: TimeActivityInput): Promise<{ id: string }>;
  deleteTimeActivity(id: string): Promise<void>;
  timesheet(workerType: WorkerType, workerId: string, weekOf: string): Promise<Timesheet>;
  saveTimesheet(input: TimesheetInput): Promise<void>;
  /** Time by employee for one project. */
  projectTimeReport(projectId: string): Promise<TimeReportGroup[]>;
  // M7-3b billable expenses (design/m7-po-1099-mileage.md).
  /** Off (and nothing to edit) when the engine has no billable module. */
  billableSettings(): Promise<BillableSettings>;
  saveBillableSettings(s: BillableSettings): Promise<BillableSettings>;
  billableCharges(opts: { customerId: string; status?: 'unbilled' | 'billed' }): Promise<BillableCharge[]>;
  billableCharge(id: string): Promise<BillableCharge>;

  // M7.4c budgets (design-drafts/m7-item4.md). The two budget reports run through `report()`.
  budgets(): Promise<Budget[]>;
  budget(id: string): Promise<Budget>;
  createBudget(input: BudgetInput): Promise<Budget>;
  updateBudget(id: string, patch: BudgetUpdate): Promise<Budget>;
  deleteBudget(id: string): Promise<void>;
  copyBudget(id: string, input: { name: string; fiscalYear?: number }): Promise<Budget>;
  /** The grid for one subdivision (the first one when omitted on a subdivided budget). */
  budgetGrid(id: string, subdivisionId?: string | null): Promise<BudgetGrid>;
  /** Saves changed cells only; answers the updated grid. */
  saveBudgetGrid(id: string, subdivisionId: string | null, cells: BudgetCellChange[]): Promise<BudgetGrid>;

  // M7-3d mileage (design/m7-po-1099-mileage.md). Trips post nothing.
  /** Every vehicle, active and inactive, by name. */
  vehicles(): Promise<Vehicle[]>;
  saveVehicle(id: string | null, input: VehicleInput): Promise<Vehicle>;
  /** Refused with VEHICLE_IN_USE when the vehicle has trips. */
  deleteVehicle(id: string): Promise<void>;
  /** One page of trips, newest first, with each business trip's deduction. */
  trips(query?: TripQuery): Promise<TripList>;
  trip(id: string): Promise<Trip>;
  saveTrip(id: string | null, input: TripInput): Promise<{ id: string }>;
  deleteTrip(id: string): Promise<void>;
  /** Standard mileage rates, latest start date first. */
  mileageRates(): Promise<MileageRate[]>;
  saveMileageRate(id: string | null, input: MileageRateInput): Promise<MileageRate>;
  deleteMileageRate(id: string): Promise<void>;
  mileageSettings(): Promise<MileageSettings>;
  saveMileageSettings(input: MileageSettings): Promise<MileageSettings>;
  /** Refused with MILEAGE_RATE_MISSING (payload `{ dates }`) when a business trip has no rate. */
  mileageDeduction(query: { from: string; to: string; vehicleId?: string }): Promise<MileageDeductionReport>;
  // M7d online payment refunds (design/m7d-refunds-fees.md). Sample data has no online payments.
  /** Settled online payments that can still be refunded (or have a refund in flight). */
  onlinePayments(): Promise<OnlinePayment[]>;
  /** Sends a full or partial refund to the payment provider. */
  refundOnlinePayment(id: string, input: { amount: number; reason: string }): Promise<OnlineRefundResult>;
  onlineRefunds(id: string): Promise<OnlineRefund[]>;
  onlineFees(id: string): Promise<OnlineFee[]>;
  // M7-3c purchase orders (design/m7-po-1099-mileage.md). Bills and expenses receive them via `purchaseOrderLines`.
  /** False when the engine has no purchase order module (screens hide the purchase order UI). */
  purchaseOrdersEnabled(): Promise<boolean>;
  /** Newest first, with their lines. */
  purchaseOrders(opts?: { vendorId?: string; status?: PurchaseOrderStatus }): Promise<PurchaseOrderDetail[]>;
  purchaseOrder(id: string): Promise<PurchaseOrderDetail>;
  savePurchaseOrder(id: string | null, input: PurchaseOrderInput): Promise<{ id: string; poNumber: string }>;
  /** Closes the whole order, or only `lineIds`. */
  closePurchaseOrder(id: string, lineIds?: string[]): Promise<PurchaseOrderDetail>;
  reopenPurchaseOrder(id: string, lineIds?: string[]): Promise<PurchaseOrderDetail>;
  /** Only while nothing has been received. */
  deletePurchaseOrder(id: string): Promise<void>;
  linkedPurchaseOrders(documentType: 'bill' | 'expense', id: string): Promise<LinkedPurchaseOrder[]>;
  // M7e (design/m7e-portal-finish.md).
  /** Online payments with a processing fee document (posted or voided), refunded or not. */
  onlineFeePayments(): Promise<OnlinePayment[]>;
  /** Voids a processing fee (reverses it on its fee date). `reason` is optional (500 characters). */
  voidOnlineFee(id: string, reason?: string): Promise<OnlineFee>;
  /** Views of these invoices (at most 200 ids per call); invoices never viewed are left out. */
  invoiceViews(ids: string[]): Promise<InvoiceView[]>;
  // M8 P9b (G22) bad-debt write-off.
  /** Writes off the invoice's open balance to an expense account (one balanced entry: expense / A/R). */
  writeOffInvoice(id: string, input: InvoiceWriteOffInput): Promise<void>;
  /** Cancels the write-off; the engine keeps the journal lines and posts a same-date reversal. */
  cancelInvoiceWriteOff(id: string): Promise<void>;
  // M8 P6 find and fix transactions (design/m8-p6-find-fix.md).
  /** Engine global search (contacts, items, accounts, transactions by name, number, reference or amount). */
  search(q: string, limit?: number): Promise<EngineSearchResult[]>;
  payment(id: string): Promise<PaymentDetail>;
  updatePayment(
    id: string,
    input: PaymentInput,
  ): Promise<{ id: string; paymentNo: string; gainLoss?: RealizedGainLoss }>;
  /** Voids (never deletes) a received payment: zero amounts, invoices reopen, ledger reversed on its date. */
  voidPayment(id: string, reason?: string): Promise<void>;
  billPayment(id: string): Promise<BillPaymentDetail>;
  updateBillPayment(
    id: string,
    input: BillPaymentInput,
  ): Promise<{ id: string; gainLoss?: RealizedGainLoss }>;
  voidBillPayment(id: string, reason?: string): Promise<void>;
  // M8-FX slice 2 (design/m8-fx-multi-currency.md): switch, currencies, stored rates.
  /** Null when the engine has no multi-currency module. */
  fxSettings(): Promise<FxSettings | null>;
  /** Turns multi-currency on (the web app never turns it off). */
  enableMultiCurrency(): Promise<FxSettings>;
  currencies(): Promise<Currency[]>;
  addCurrency(input: CurrencyInput): Promise<void>;
  removeCurrency(code: string): Promise<void>;
  exchangeRates(): Promise<ExchangeRate[]>;
  saveExchangeRate(id: string | null, input: ExchangeRateInput): Promise<ExchangeRate>;
  deleteExchangeRate(id: string): Promise<void>;
  /** Slice 3: 1 `code` in `home` from the operator's rate feed (only when `feedConfigured`). */
  latestFeedRate(code: string, home: string): Promise<string>;
  // M8-FX fx-3b (design/m8-fx-multi-currency.md, "fx-3b web").
  /** The default rate for `code` on `date` (latest stored on or before it); null when none is stored. */
  resolveExchangeRate(code: string, date: string): Promise<string | null>;
  /** Open invoices (receive) or bills (pay) with currency and home due amount; one contact / currency when given. */
  fxOpenDocuments(
    kind: FxPaymentKind,
    opts: { contactId?: string; currency?: string },
  ): Promise<FxOpenDocument[]>;
  /** The realized gain/loss a payment would post; nothing is written. */
  paymentFxPreview(req: FxPaymentPreviewRequest): Promise<FxPaymentPreview>;
}

/** True when the screens read sample data: only in a demo session, never when signed out. */
export function isSampleData(): boolean {
  return getSession()?.mode === 'demo';
}

export function ds(): DataSource {
  return isSampleData() ? mockSource : engineSource;
}
