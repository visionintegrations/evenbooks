/**
 * The report viewer keeps its whole customisation in the URL search params, so a drill-down is a plain link and
 * Back restores the report it came from. Saved reports store the same object.
 */
import type { ReportParams } from '@/data/engine/reports';
import { COLUMNS_BY, type ColumnsBy, type ReportDef } from './catalog';
import { formatDate } from '@/lib/dates';
import { periodRange } from './periods';
import type { DrillQuery } from './report-model';

export interface ReportSearch {
  /** Period preset (`periods.ts`); `custom` uses from/to. */
  period?: string;
  from?: string;
  to?: string;
  basis?: 'accrual' | 'cash';
  rows?: 'active' | 'all' | 'nonzero';
  /** Display columns by (only choices the report offers are used). */
  columns?: ColumnsBy;
  classIds?: string[];
  locationIds?: string[];
  contactIds?: string[];
  /** Transaction detail opened from a cell: the engine's drill query. */
  drill?: DrillQuery;
  /** The saved report being viewed (for "Save as custom report" to update it). */
  saved?: string;
  /** Budget reports: the budget to run (the viewer picks the first budget when missing). */
  budgetId?: string;
}

/** Period preset of budget reports: the budget's own fiscal year (no dates sent; the engine uses the budget's). */
export const BUDGET_PERIOD = 'budget_year';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^\d{1,12}$/;

const ids = (v: unknown): string[] | undefined => {
  const list = Array.isArray(v)
    ? v
    : typeof v === 'string' || typeof v === 'number'
      ? String(v).split(',')
      : [];
  const out = list.map(String).filter((x) => ID.test(x));
  return out.length ? out : undefined;
};

function drillOf(v: unknown): DrillQuery | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: DrillQuery = {};
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[a-zA-Z]{1,40}$/.test(k)) continue;
    if (Array.isArray(raw)) {
      const vals = raw.filter((x) => typeof x === 'string' || typeof x === 'number') as Array<
        string | number
      >;
      if (vals.length) out[k] = vals.map((x) => String(x).slice(0, 40));
    } else if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      out[k] = typeof raw === 'string' ? raw.slice(0, 60) : raw;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** Validates untrusted search params (also used for saved-report options). */
export function parseReportSearch(s: Record<string, unknown>): ReportSearch {
  const out: ReportSearch = {};
  if (typeof s.period === 'string' && /^[a-z0-9_]{1,40}$/.test(s.period)) out.period = s.period;
  if (typeof s.from === 'string' && ISO.test(s.from)) out.from = s.from;
  if (typeof s.to === 'string' && ISO.test(s.to)) out.to = s.to;
  if (s.basis === 'accrual' || s.basis === 'cash') out.basis = s.basis;
  if (s.rows === 'active' || s.rows === 'all' || s.rows === 'nonzero') out.rows = s.rows;
  if (typeof s.columns === 'string' && (COLUMNS_BY as readonly string[]).includes(s.columns)) {
    out.columns = s.columns as ColumnsBy;
  }
  const classIds = ids(s.classIds);
  const locationIds = ids(s.locationIds);
  const contactIds = ids(s.contactIds);
  if (classIds) out.classIds = classIds;
  if (locationIds) out.locationIds = locationIds;
  if (contactIds) out.contactIds = contactIds;
  const budgetId = ids(s.budgetId)?.[0];
  if (budgetId) out.budgetId = budgetId;
  const drill = drillOf(s.drill);
  if (drill) out.drill = drill;
  if (
    (typeof s.saved === 'string' || typeof s.saved === 'number') &&
    /^[a-z0-9]{1,24}$/i.test(String(s.saved))
  ) {
    out.saved = String(s.saved);
  }
  return out;
}

/** QBO defaults: period reports open on "This year-to-date", as-of reports on today. */
export function defaultPeriod(def: ReportDef): string {
  if (def.options.includes('budget')) return BUDGET_PERIOD;
  return def.options.includes('asOf') ? 'today' : 'this_year_td';
}

/** The dates a search resolves to (preset first, else custom from/to). */
export function resolveDates(
  def: ReportDef,
  search: ReportSearch,
  today: string,
  fiscalStartMonth: number,
): { from: string; to: string } {
  const preset = search.period ?? (search.from || search.to ? 'custom' : defaultPeriod(def));
  if (preset === BUDGET_PERIOD) return { from: '', to: '' };
  const range = preset === 'custom' ? null : periodRange(preset, today, fiscalStartMonth);
  const r = range ?? { from: search.from ?? '', to: search.to ?? '' };
  // As-of reports only use the end date ("All dates" means as of today).
  if (def.options.includes('asOf')) return { from: '', to: r.to || today };
  return r;
}

/** Engine parameters for a viewer search. */
export function toReportParams(
  def: ReportDef,
  search: ReportSearch,
  today: string,
  fiscalStartMonth: number,
): ReportParams {
  const { from, to } = resolveDates(def, search, today, fiscalStartMonth);
  const has = (o: ReportDef['options'][number]) => def.options.includes(o);
  return {
    from,
    to,
    ...(has('basis') ? { basis: search.basis ?? 'accrual' } : {}),
    rows: search.rows ?? 'active',
    ...(search.columns && def.columnsBy?.includes(search.columns) ? { columns: search.columns } : {}),
    ...(has('class') && search.classIds ? { classIds: search.classIds } : {}),
    ...(has('location') && search.locationIds ? { locationIds: search.locationIds } : {}),
    ...((has('customer') || has('vendor')) && search.contactIds ? { contactIds: search.contactIds } : {}),
    ...(search.drill ? { drill: search.drill } : {}),
    ...(has('budget') && search.budgetId ? { budgetId: search.budgetId } : {}),
  };
}

/**
 * Header of a drill-down view: the drill query's own period and basis (the viewer hides its period and basis
 * controls there). A balance sheet drill has no start date: "All dates through <end>".
 */
export function drillHeader(drill: DrillQuery): { period: string; basis: string; to: string } {
  const iso = (v: unknown) => (typeof v === 'string' && ISO.test(v) ? v : '');
  const from = iso(drill.fromDate);
  const to = iso(drill.toDate);
  const period =
    from && to
      ? `${formatDate(from)} - ${formatDate(to)}`
      : to
        ? `All dates through ${formatDate(to)}`
        : from
          ? `Since ${formatDate(from)}`
          : 'All dates';
  const basis = drill.basis === 'cash' ? 'Cash Basis' : drill.basis === 'accrual' ? 'Accrual Basis' : '';
  return { period, basis, to };
}

/** Where a detail row opens: the web's own screen for the transaction, or null. */
export function transactionHref(link: { referenceType: string; referenceId: string }): string | null {
  const id = encodeURIComponent(link.referenceId);
  switch (link.referenceType) {
    case 'SaleInvoice':
      return `/invoices/${id}`;
    case 'Bill':
      return `/bills/${id}`;
    case 'Expense':
      return `/expenses/${id}`;
    case 'PurchaseOrder':
      return `/purchase-orders/${id}`;
    // M8 P2. Cashflow transactions (transfers and also other bank transactions) have no screen of their own yet.
    case 'BankDeposit':
      return `/bank-deposits/${id}`;
    case 'CreditCardCredit':
      return `/credit-card-credits/${id}`;
    // M8 P8.
    case 'InventoryAdjustment':
      return `/inventory-adjustments/${id}`;
    default:
      return null;
  }
}

/** Human labels for engine reference types (detail rows without a screen show these). */
export const REFERENCE_LABELS: Record<string, string> = {
  SaleInvoice: 'Invoice',
  SaleReceipt: 'Sales receipt',
  PaymentReceive: 'Payment',
  CreditNote: 'Credit memo',
  Bill: 'Bill',
  BillPayment: 'Bill payment',
  VendorCredit: 'Vendor credit',
  Expense: 'Expense',
  PurchaseOrder: 'Purchase order',
  ManualJournal: 'Journal entry',
  InventoryAdjustment: 'Inventory qty adjust',
  BankDeposit: 'Deposit',
  CreditCardCredit: 'Credit card credit',
};
