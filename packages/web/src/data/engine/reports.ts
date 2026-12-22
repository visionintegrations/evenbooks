/**
 * C3 reports for API sessions. `reportPlan` maps a catalogue key + the viewer's options to one engine call (pure,
 * tested); `runReport` makes the call and maps the answer to the shared row model (`features/reports/report-model`).
 *
 * - Upstream statements (`/api/reports/*`) are read with `accept: application/json+table`.
 * - Evenbooks reports (`/api/ob/reports/*`) return the row model directly, including drill-downs.
 * - P&L by Class / Location is A2's `profit-loss-by-dimension` (flat rows with depth).
 */
import {
  mapEngineTable,
  mapObReport,
  type CellValue,
  type DrillQuery,
  type ObRawReport,
  type ReportRow,
  type ReportTable,
  type EngineTableRaw,
} from '@/features/reports/report-model';
import type { ColumnsBy } from '@/features/reports/catalog';
import { formatMoney } from '@/lib/money';
import type { SavedReport, SavedReportInput } from '../types';
import { listAccounts } from './accounts';
import { ApiError } from '@/lib/api/errors';
import { request, type EnginePath } from './http';
import { allPages } from './paging';
import {
  AGING_FX_FILTER_NOTICE,
  AGING_FX_TOO_MANY_NOTICE,
  foreignBalances,
  withForeignBalanceColumn,
  withNotice,
} from '@/features/reports/aging-fx';
import { getFxSettings } from './fx';
import { listCustomers } from './customers';
import { mapInvoiceSummary, type RawInvoice } from './invoices';
import { mapBillSummary, listVendors, type RawBill } from './purchases';
import { todayIso } from '@/lib/dates';

export interface ReportParams {
  /** ISO dates; '' or missing = open-ended. */
  from?: string;
  to?: string;
  basis?: 'accrual' | 'cash';
  rows?: 'active' | 'all' | 'nonzero';
  /** Display columns by (P&L, Balance Sheet). */
  columns?: ColumnsBy;
  classIds?: string[];
  locationIds?: string[];
  /** Customer or vendor ids (the report decides which). */
  contactIds?: string[];
  /** Transaction detail opened from a drill-down: the engine's own query, used as-is. */
  drill?: DrillQuery;
  /** Budget reports (M7.4c): the budget to run. */
  budgetId?: string;
}

type Query = Record<string, string | number | boolean | undefined>;

/** Which money columns of account rows link to the transaction detail, and whether the period start applies. */
export interface EngineDrill {
  columns: 'first' | 'last' | 'all';
  periodStart: boolean;
}

export type ReportPlan =
  | { kind: 'engine'; path: EnginePath; query: Query; drill?: EngineDrill }
  | { kind: 'ob'; path: EnginePath; query: Query }
  | { kind: 'dimension'; query: Query }
  | { kind: 'accounts' }
  | { kind: 'salesTax'; query: Query }
  | { kind: 'empty'; notice: string }
  | { kind: 'openPurchaseOrders'; query: Query; vendorIds: string[] };

const list = (ids?: string[]) => (ids?.length ? ids.join(',') : undefined);
const date = (d?: string) => (d ? d : undefined);

function common(p: ReportParams): Query {
  return {
    fromDate: date(p.from),
    toDate: date(p.to),
    basis: p.basis ?? 'accrual',
    classIds: list(p.classIds),
    locationIds: list(p.locationIds),
  };
}

function engineRows(p: ReportParams): Query {
  return {
    noneZero: p.rows === 'nonzero' ? true : undefined,
    onlyActive: p.rows === 'active' ? true : undefined,
  };
}

const ob = (path: string, query: Query): ReportPlan => ({
  kind: 'ob',
  path: `/api/ob/reports/${path}` as EnginePath,
  query,
});

/** The engine call behind a report; null when the key is not runnable. */
export function reportPlan(key: string, p: ReportParams): ReportPlan | null {
  const base = common(p);
  const pnl = { ...base, ...engineRows(p) };
  const pnlDrill: EngineDrill = { columns: 'first', periodStart: true };
  const bsDrill: EngineDrill = { columns: 'first', periodStart: false };
  const asOf = { asDate: date(p.to) };
  const contacts = list(p.contactIds);
  const engine = (path: string, query: Query, drill?: EngineDrill): ReportPlan => ({
    kind: 'engine',
    path: `/api/reports/${path}` as EnginePath,
    query,
    ...(drill ? { drill } : {}),
  });
  const prevYear = { previousYear: true, previousYearAmountChange: true, previousYearPercentageChange: true };
  const txn = (q: Query) => ob('transactions', { ...base, contactIds: contacts, ...q });
  const open = (type: 'invoice' | 'bill', groupBy: 'contact' | 'aging', extra: Query = {}) =>
    ob('open-documents', {
      type,
      groupBy,
      asDate: date(p.to),
      contactIds: contacts,
      classIds: base.classIds,
      locationIds: base.locationIds,
      ...extra,
    });

  const dims = { classIds: base.classIds, locationIds: base.locationIds };
  // Customer / Vendor Balance Detail: every A/R (A/P) ledger line per contact through the as-of date, so the total
  // is the contact's balance and ties to the Balance Summary (open invoices less credit memos and unapplied
  // payments). Accrual: A/R and A/P exist on that basis only.
  const balanceDetail = (accountTypes: string, contactKind: 'customer' | 'vendor') =>
    ob('transactions', {
      toDate: date(p.to),
      basis: 'accrual',
      accountTypes,
      contactKind,
      contactIds: contacts,
      groupBy: 'contact',
    });

  const periods = { months: 'month', quarters: 'quarter', years: 'year' } as const;
  const period = p.columns && p.columns in periods ? periods[p.columns as keyof typeof periods] : undefined;
  const byPeriod = period ? { displayColumnsType: 'date_periods', displayColumnsBy: period } : {};

  switch (key) {
    case 'profit-and-loss':
      if (p.columns === 'customers') return reportPlan('profit-and-loss-by-customer', p);
      if (p.columns === 'classes') return reportPlan('profit-and-loss-by-class', p);
      if (p.columns === 'locations') return reportPlan('profit-and-loss-by-location', p);
      return engine(
        'profit-loss-sheet',
        { ...pnl, ...byPeriod },
        period ? { columns: 'last', periodStart: true } : pnlDrill,
      );
    case 'profit-and-loss-comparison':
      return engine('profit-loss-sheet', { ...pnl, ...prevYear }, pnlDrill);
    case 'profit-and-loss-by-month':
      return engine(
        'profit-loss-sheet',
        { ...pnl, displayColumnsType: 'date_periods', displayColumnsBy: 'month' },
        { columns: 'last', periodStart: true },
      );
    case 'quarterly-profit-and-loss':
      return engine(
        'profit-loss-sheet',
        { ...pnl, displayColumnsType: 'date_periods', displayColumnsBy: 'quarter' },
        { columns: 'last', periodStart: true },
      );
    case 'profit-and-loss-percent-of-income':
      return engine('profit-loss-sheet', { ...pnl, percentageIncome: true }, pnlDrill);
    case 'profit-and-loss-by-class':
    case 'profit-and-loss-by-location':
      return {
        kind: 'dimension',
        // The other dimension's filter applies too (the server drops the grouped one from the base filter).
        // Rows to show is applied by the viewer (the endpoint has no rows option).
        query: {
          dimension: key.endsWith('class') ? 'class' : 'location',
          fromDate: base.fromDate,
          toDate: base.toDate,
          basis: base.basis,
          classIds: base.classIds,
          locationIds: base.locationIds,
        },
      };
    case 'profit-and-loss-by-customer':
      return ob('profit-loss-by-contact', { ...base, contactKind: 'customer', showRows: p.rows });
    case 'profit-and-loss-detail':
      return txn({ accountScope: 'pnl', groupBy: 'account' });
    case 'balance-sheet':
      return engine(
        'balance-sheet',
        { ...pnl, ...byPeriod },
        period ? { columns: 'last', periodStart: false } : bsDrill,
      );
    case 'balance-sheet-comparison':
      return engine('balance-sheet', { ...pnl, ...prevYear }, bsDrill);
    case 'balance-sheet-detail':
      return txn({ accountScope: 'balance_sheet', groupBy: 'account', openingBalance: true });
    case 'statement-of-cash-flows':
      return engine('cashflow-statement', { fromDate: base.fromDate, toDate: base.toDate, ...engineRows(p) });
    case 'trial-balance':
      return engine('trial-balance-sheet', pnl, { columns: 'all', periodStart: false });
    case 'general-ledger':
      return engine('general-ledger', base);
    case 'journal':
      return engine('journal', { fromDate: base.fromDate, toDate: base.toDate });

    case 'ar-aging-summary':
      return engine('receivable-aging-summary', { ...asOf, ...dims, customersIds: contacts });
    case 'ap-aging-summary':
      return engine('payable-aging-summary', { ...asOf, ...dims, vendorsIds: contacts });
    case 'customer-balance-summary':
      return engine('customer-balance-summary', { ...asOf, customersIds: contacts });
    case 'vendor-balance-summary':
      return engine('vendor-balance-summary', { ...asOf, vendorsIds: contacts });
    case 'ar-aging-detail':
      return open('invoice', 'aging');
    case 'collections':
      return open('invoice', 'contact', { overdueOnly: true });
    case 'open-invoices':
      return open('invoice', 'contact');
    case 'customer-balance-detail':
      return balanceDetail('accounts-receivable', 'customer');
    case 'ap-aging-detail':
      return open('bill', 'aging');
    case 'unpaid-bills':
      return open('bill', 'contact');
    case 'vendor-balance-detail':
      return balanceDetail('accounts-payable', 'vendor');
    case 'invoice-list':
      return ob('document-list', {
        type: 'invoice',
        fromDate: base.fromDate,
        toDate: base.toDate,
        ...dims,
        contactIds: contacts,
      });
    case 'bill-payment-list':
      return ob('document-list', {
        type: 'bill_payment',
        fromDate: base.fromDate,
        toDate: base.toDate,
        ...dims,
        contactIds: contacts,
      });

    case 'sales-by-customer-summary':
      return ob('contact-summary', { ...base, kind: 'sales_by_customer' });
    case 'income-by-customer-summary':
      return ob('contact-summary', { ...base, kind: 'income_by_customer' });
    case 'expenses-by-vendor-summary':
      return ob('contact-summary', { ...base, kind: 'expenses_by_vendor' });
    case 'sales-by-customer-detail':
      return txn({ accountTypes: 'income,other-income', contactKind: 'customer', groupBy: 'contact' });
    case 'transaction-list-by-customer':
      return txn({ contactKind: 'customer', groupBy: 'contact', layout: 'transactions' });
    case 'transaction-list-by-vendor':
      return txn({ contactKind: 'vendor', groupBy: 'contact', layout: 'transactions' });
    case 'sales-by-product-summary':
      return engine('sales-by-items', { fromDate: base.fromDate, toDate: base.toDate });
    case 'purchases-by-product-detail':
      return engine('purchases-by-items', { fromDate: base.fromDate, toDate: base.toDate });
    case 'inventory-valuation-summary':
      return engine('inventory-valuation', asOf);
    case 'inventory-valuation-detail':
      return engine('inventory-item-details', { fromDate: base.fromDate, toDate: base.toDate });

    case 'transaction-detail-by-account':
      return p.drill ? ob('transactions', drillQuery(p.drill)) : txn({ groupBy: 'account' });
    case 'transaction-list-by-date':
      return txn({ groupBy: 'none', layout: 'transactions' });
    case 'sales-tax-liability':
      // C2 contract: snake_case query keys.
      return {
        kind: 'salesTax',
        query: { from_date: base.fromDate, to_date: base.toDate, basis: base.basis },
      };
    case 'account-list':
      return { kind: 'accounts' };
    case 'budget-overview':
    case 'budget-vs-actuals': {
      if (!p.budgetId) return { kind: 'empty', notice: 'Choose a budget to run this report.' };
      // M7.4c contract: snake_case query keys; columns total | months | quarters | subdivision.
      const budgetColumns = (['months', 'quarters', 'subdivision'] as const).find((c) => c === p.columns);
      return ob(key, {
        budget_id: p.budgetId,
        columns: budgetColumns ?? 'total',
        from_date: base.fromDate,
        to_date: base.toDate,
        ...(key === 'budget-vs-actuals' ? { basis: base.basis } : {}),
      });
    }
    case 'open-purchase-orders':
      // M7-3c contract: snake_case query keys, one vendor at a time (several are filtered here).
      return {
        kind: 'openPurchaseOrders',
        query: {
          vendor_id: p.contactIds?.length === 1 ? p.contactIds[0] : undefined,
          from_date: base.fromDate,
          to_date: base.toDate,
        },
        vendorIds: p.contactIds ?? [],
      };
    default:
      return null;
  }
}

/** A drill query as engine query params (arrays comma-joined, as the DTOs accept). */
export function drillQuery(d: DrillQuery): Query {
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v]));
}

/** Account drill for engine statements: the same period, basis and Class/Location filter as the report. */
export function accountDrillFor(
  plan: Extract<ReportPlan, { kind: 'engine' }>,
): ((accountId: string, moneyKeys: string[]) => Record<string, DrillQuery>) | undefined {
  if (!plan.drill) return undefined;
  const { columns, periodStart } = plan.drill;
  const q = plan.query;
  return (accountId, moneyKeys) => {
    const drill: DrillQuery = { accountIds: [accountId] };
    if (periodStart && q.fromDate) drill.fromDate = String(q.fromDate);
    if (q.toDate) drill.toDate = String(q.toDate);
    if (q.basis) drill.basis = String(q.basis);
    if (q.classIds) drill.classIds = String(q.classIds).split(',');
    if (q.locationIds) drill.locationIds = String(q.locationIds).split(',');
    const keys =
      columns === 'all' ? moneyKeys : columns === 'last' ? moneyKeys.slice(-1) : moneyKeys.slice(0, 1);
    return Object.fromEntries(keys.map((k) => [k, drill]));
  };
}

interface DimensionRaw {
  title: string;
  categoryId: number;
  columns: { key: string; label: string; optionId?: number | null }[];
  rows: {
    id: string | number;
    name: string;
    nodeType?: string;
    depth: number;
    values: Record<string, number>;
  }[];
  query?: { fromDate?: string; toDate?: string; basis?: string };
}

/**
 * Maps A2's P&L by Class / Location. The answer is camelised, so column keys (values keys) are camelised the same
 * way. Rows arrive flat with a depth: a row followed by deeper rows is a section (its values become a "Total" row
 * after its children), an account row is data, anything else (Gross Profit, Net Income) is a total.
 */
export function mapDimensionReport(raw: DimensionRaw): ReportTable {
  const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  const cols = raw.columns.map((c) => ({ ...c, key: camel(c.key) }));
  const q = raw.query ?? {};
  const drillFor = (accountId: string): Record<string, DrillQuery> =>
    Object.fromEntries(
      cols.map((c) => {
        const d: DrillQuery = { accountIds: [accountId] };
        if (q.fromDate) d.fromDate = q.fromDate;
        if (q.toDate) d.toDate = q.toDate;
        if (q.basis) d.basis = q.basis;
        if (c.optionId) d.trackingOptionIds = [c.optionId];
        else if (c.key !== 'total') d.trackingUnassignedCategoryIds = [raw.categoryId];
        return [c.key, d];
      }),
    );
  const cellsOf = (r: DimensionRaw['rows'][number], name: string) => {
    const cells: Record<string, CellValue> = { name };
    cols.forEach((c) => (cells[c.key] = r.values[c.key] ?? 0));
    return cells;
  };
  // A parent account's row carries what was posted to the parent itself (blank when nothing was); its "Total"
  // row keeps the rolled-up values.
  const ownCellsOf = (index: number, r: DimensionRaw['rows'][number]) => {
    const subAccounts: DimensionRaw['rows'] = [];
    for (const next of raw.rows.slice(index + 1)) {
      if (next.depth <= r.depth) break;
      if (next.depth === r.depth + 1) subAccounts.push(next);
    }
    const own = cols.map((c) => {
      const rest = subAccounts.reduce((sum, s) => sum - (s.values[c.key] ?? 0), r.values[c.key] ?? 0);
      return [c.key, Math.round(rest * 1000) / 1000 || 0] as const;
    });
    return own.every(([, v]) => v === 0) ? { name: r.name } : { name: r.name, ...Object.fromEntries(own) };
  };
  let i = 0;
  const build = (depth: number): ReportRow[] => {
    const out: ReportRow[] = [];
    while (i < raw.rows.length && (raw.rows[i]?.depth ?? 0) >= depth) {
      const r = raw.rows[i];
      if (!r) break;
      i += 1;
      const hasChildren = (raw.rows[i]?.depth ?? -1) > r.depth;
      const isAccount = (r.nodeType ?? '').toUpperCase() === 'ACCOUNT';
      if (hasChildren) {
        const cells = isAccount ? ownCellsOf(i - 1, r) : { name: r.name };
        const children = build(r.depth + 1);
        out.push({
          id: `${r.nodeType ?? ''}:${r.id}`,
          kind: 'section',
          cells,
          ...(isAccount ? { drill: drillFor(String(r.id)) } : {}),
          children: [
            ...children,
            { id: `${r.nodeType ?? ''}:${r.id}:total`, kind: 'total', cells: cellsOf(r, `Total ${r.name}`) },
          ],
        });
      } else {
        out.push({
          id: `${r.nodeType ?? ''}:${r.id}`,
          kind: isAccount ? 'data' : 'total',
          cells: cellsOf(r, r.name),
          ...(isAccount ? { drill: drillFor(String(r.id)) } : {}),
        });
      }
    }
    return out;
  };
  return {
    title: raw.title,
    columns: [
      { key: 'name', label: '', type: 'text' },
      ...cols.map((c) => ({ key: c.key, label: c.label, type: 'money' as const })),
    ],
    rows: build(0),
  };
}

interface SalesTaxRateRaw {
  taxRateId: number;
  name: string;
  rate: number;
  collected: number;
}

/** C2 `GET /api/ob/sales-tax/liability`, camelised. Amounts are decimals in base currency. */
export interface SalesTaxLiabilityRaw {
  fromDate?: string | null;
  toDate?: string | null;
  basis?: string;
  agencyId?: number | null;
  agencies: {
    agencyId: number;
    agencyName: string;
    collected: number;
    adjusted: number;
    paid: number;
    owed: number;
    rates?: SalesTaxRateRaw[];
  }[];
  unassigned?: { collected: number; other: number; owed: number; rates?: SalesTaxRateRaw[] };
  totals: { collected: number; adjusted: number; paid: number; owed: number };
  ledgerBalance?: number | null;
}

const SALES_TAX_COLUMNS: ReportTable['columns'] = [
  { key: 'name', label: '', type: 'text' },
  { key: 'collected', label: 'Tax collected', type: 'money' },
  { key: 'adjusted', label: 'Adjustments', type: 'money' },
  { key: 'paid', label: 'Payments', type: 'money' },
  { key: 'owed', label: 'Balance owed', type: 'money' },
];

/** Sales Tax Liability: one section per agency (its rates as rows), unassigned tax, then the total. */
export function mapSalesTaxLiability(raw: SalesTaxLiabilityRaw, title: string): ReportTable {
  const rateRow = (prefix: string, r: SalesTaxRateRaw): ReportRow => ({
    id: `${prefix}:rate:${r.taxRateId}`,
    kind: 'data',
    cells: { name: `${r.name} (${r.rate}%)`, collected: r.collected, adjusted: null, paid: null, owed: null },
  });
  const rows: ReportRow[] = raw.agencies.map((a) => ({
    id: `agency:${a.agencyId}`,
    kind: 'section',
    cells: { name: a.agencyName },
    children: [
      ...(a.rates ?? []).map((r) => rateRow(`agency:${a.agencyId}`, r)),
      {
        id: `agency:${a.agencyId}:total`,
        kind: 'total',
        cells: {
          name: `Total ${a.agencyName}`,
          collected: a.collected,
          adjusted: a.adjusted,
          paid: a.paid,
          owed: a.owed,
        },
      },
    ],
  }));
  const u = raw.unassigned;
  if (u && (u.collected || u.other || u.owed || u.rates?.length)) {
    rows.push({
      id: 'unassigned',
      kind: 'section',
      cells: { name: 'No agency assigned' },
      children: [
        ...(u.rates ?? []).map((r) => rateRow('unassigned', r)),
        ...(u.other
          ? [
              {
                id: 'unassigned:other',
                kind: 'data' as const,
                cells: {
                  name: 'Other Sales Tax Payable entries',
                  collected: null,
                  adjusted: u.other,
                  paid: null,
                  owed: null,
                },
              },
            ]
          : []),
        {
          id: 'unassigned:total',
          kind: 'total',
          cells: {
            name: 'Total no agency assigned',
            collected: u.collected,
            adjusted: u.other,
            paid: 0,
            owed: u.owed,
          },
        },
      ],
    });
  }
  rows.push({
    id: 'grand_total',
    kind: 'grand_total',
    cells: { name: 'TOTAL', ...raw.totals },
  });
  const ledger = raw.ledgerBalance;
  const notice =
    ledger === null || ledger === undefined
      ? undefined
      : `Sales Tax Payable account balance for the period: ${ledger.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return { title, columns: SALES_TAX_COLUMNS, rows, ...(notice ? { notice } : {}) };
}

/** Shown while the server has no C2 sales tax module (the endpoint answers 404). */
export function salesTaxUnavailable(title: string): ReportTable {
  return {
    title,
    columns: SALES_TAX_COLUMNS,
    rows: [],
    notice: 'Sales tax liability is not available on this server yet. It arrives with the sales tax module.',
  };
}

/** M7-3c `GET /api/ob/reports/open-purchase-orders`, camelised. Amounts are decimals. */
export interface OpenPurchaseOrdersRaw {
  rows: {
    purchaseOrderId: number | string;
    poNumber: string;
    poDate: string;
    vendorId: number | string;
    vendorName: string;
    lineId: number | string;
    lineType: string;
    description?: string | null;
    orderedQuantity?: number | string | null;
    receivedQuantity?: number | string | null;
    remainingQuantity?: number | string | null;
    orderedAmount?: number | string | null;
    receivedAmount?: number | string | null;
    openAmount: number | string;
    currencyCode?: string | null;
  }[];
  total?: { openAmount: number | string } | null;
}

const OPEN_PO_COLUMNS: ReportTable['columns'] = [
  { key: 'poDate', label: 'Date', type: 'date' },
  { key: 'poNumber', label: 'No.', type: 'text' },
  { key: 'vendor', label: 'Vendor', type: 'text' },
  { key: 'description', label: 'Description', type: 'text' },
  { key: 'ordered', label: 'Ordered', type: 'number' },
  { key: 'received', label: 'Received', type: 'number' },
  { key: 'remaining', label: 'Remaining', type: 'number' },
  { key: 'orderedAmount', label: 'Amount', type: 'money' },
  { key: 'openAmount', label: 'Open amount', type: 'money' },
];

/**
 * Open Purchase Order List: one row per open line (quantities on item lines only), linked to its order, and a
 * total of the open amount. `vendorIds` (several picked) filters the rows here.
 */
export function mapOpenPurchaseOrders(
  raw: OpenPurchaseOrdersRaw,
  title: string,
  vendorIds: string[] = [],
): ReportTable {
  const rows = raw.rows.filter((r) => vendorIds.length < 2 || vendorIds.includes(String(r.vendorId)));
  const n = (v: number | string | null | undefined) => (v === null || v === undefined ? null : Number(v));
  const total =
    vendorIds.length < 2 && raw.total
      ? Number(raw.total.openAmount)
      : Number(rows.reduce((s, r) => s + Number(r.openAmount), 0).toFixed(2));
  return {
    title,
    columns: OPEN_PO_COLUMNS,
    rows: [
      ...rows.map((r): ReportRow => ({
        id: `po-line:${r.lineId}`,
        kind: 'data',
        cells: {
          poDate: String(r.poDate).slice(0, 10),
          poNumber: r.poNumber,
          vendor: r.vendorName,
          description: r.description ?? '',
          ordered: r.lineType === 'item' ? n(r.orderedQuantity) : null,
          received: r.lineType === 'item' ? n(r.receivedQuantity) : null,
          remaining: r.lineType === 'item' ? n(r.remainingQuantity) : null,
          orderedAmount: n(r.orderedAmount),
          openAmount: Number(r.openAmount),
        },
        link: { referenceType: 'PurchaseOrder', referenceId: String(r.purchaseOrderId) },
      })),
      {
        id: 'grand_total',
        kind: 'grand_total',
        cells: { poDate: 'TOTAL', openAmount: total },
      },
    ],
    ...(rows.length ? {} : { notice: 'No open purchase orders match these options.' }),
  };
}

const ACCEPT_TABLE = { accept: 'application/json+table' };

/** Every row of a document list, page by page (`allPages`); null when it has more than 50,000 rows. */
async function allListRows<T>(
  path: '/api/sale-invoices' | '/api/bills',
  sortBy: string,
): Promise<T[] | null> {
  const { rows, complete } = await allPages<T>(path, { column_sort_by: sortBy, sort_order: 'asc' });
  return complete ? rows : null;
}

/**
 * M8-FX slice 4: adds the "Foreign balance" column to an aging summary when multi-currency is on (`aging-fx.ts`).
 * It reads every invoice (bill), page by page. The lists can't filter by Class or Location, so with either filter
 * on the column is left off and the report says why. Any failure reading the extra data leaves the engine's table
 * as it is.
 */
export async function withAgingForeign(
  key: 'ar-aging-summary' | 'ap-aging-summary',
  table: ReportTable,
  query: Query,
): Promise<ReportTable> {
  try {
    const fx = await getFxSettings();
    if (!fx?.enabled) return table;
    if (query.classIds || query.locationIds) return withNotice(table, AGING_FX_FILTER_NOTICE);
    const asOf = String(query.asDate ?? '') || todayIso();
    if (key === 'ar-aging-summary') {
      const [contacts, raw] = await Promise.all([
        listCustomers(),
        allListRows<RawInvoice>('/api/sale-invoices', 'invoice_date'),
      ]);
      if (!raw) return withNotice(table, AGING_FX_TOO_MANY_NOTICE);
      const docs = raw.map(mapInvoiceSummary).map((i) => ({
        contactId: i.customerId,
        date: i.invoiceDate,
        open: i.balance,
        posted: i.delivered,
        ...(i.currency ? { currency: i.currency } : {}),
      }));
      return withForeignBalanceColumn(table, contacts, foreignBalances(docs, contacts, asOf, fx));
    }
    const [contacts, raw] = await Promise.all([
      listVendors(),
      allListRows<RawBill>('/api/bills', 'bill_date'),
    ]);
    if (!raw) return withNotice(table, AGING_FX_TOO_MANY_NOTICE);
    const docs = raw.map(mapBillSummary).map((b) => ({
      contactId: b.vendorId,
      date: b.billDate,
      open: b.balance,
      posted: b.open,
      ...(b.currency ? { currency: b.currency } : {}),
    }));
    return withForeignBalanceColumn(table, contacts, foreignBalances(docs, contacts, asOf, fx));
  } catch {
    return table;
  }
}

/** Runs a report for an API session. */
export async function runReport(key: string, title: string, p: ReportParams): Promise<ReportTable> {
  const plan = reportPlan(key, p);
  if (!plan) throw new Error(`Report "${title}" is not available yet.`);
  switch (plan.kind) {
    case 'engine': {
      const raw = await request<EngineTableRaw>('GET', plan.path, {
        query: plan.query,
        headers: ACCEPT_TABLE,
      });
      const drill = accountDrillFor(plan);
      const table = mapEngineTable(raw, title);
      if (key === 'ar-aging-summary' || key === 'ap-aging-summary')
        return withAgingForeign(key, table, plan.query);
      if (!drill) return table;
      const moneyKeys = table.columns.filter((c) => c.type === 'money').map((c) => c.key);
      return mapEngineTable(raw, title, { accountDrill: (id) => drill(id, moneyKeys) });
    }
    case 'ob': {
      const raw = await request<ObRawReport>('GET', plan.path, { query: plan.query });
      return { ...mapObReport(raw), title };
    }
    case 'dimension': {
      const raw = await request<DimensionRaw | { data: DimensionRaw }>(
        'GET',
        '/api/ob/reports/profit-loss-by-dimension',
        { query: plan.query },
      );
      const body = 'data' in raw ? raw.data : raw;
      return mapDimensionReport(body);
    }
    case 'salesTax': {
      try {
        const raw = await request<SalesTaxLiabilityRaw>('GET', '/api/ob/sales-tax/liability', {
          query: plan.query,
        });
        return mapSalesTaxLiability(raw, title);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return salesTaxUnavailable(title);
        throw e;
      }
    }
    case 'empty':
      return { title, columns: [{ key: 'name', label: '', type: 'text' }], rows: [], notice: plan.notice };
    case 'openPurchaseOrders': {
      try {
        const raw = await request<OpenPurchaseOrdersRaw>('GET', '/api/ob/reports/open-purchase-orders', {
          query: plan.query,
        });
        return mapOpenPurchaseOrders(raw, title, plan.vendorIds);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404)
          return {
            title,
            columns: OPEN_PO_COLUMNS,
            rows: [],
            notice: 'Purchase orders are not available on this server yet.',
          };
        throw e;
      }
    }
    case 'accounts': {
      const accounts = await listAccounts();
      return {
        title,
        columns: [
          { key: 'name', label: 'Account', type: 'text' },
          { key: 'type', label: 'Type', type: 'text' },
          { key: 'detail', label: 'Detail type', type: 'text' },
          { key: 'description', label: 'Description', type: 'text' },
          { key: 'balance', label: 'Balance', type: 'text' },
        ],
        rows: accounts
          .filter((a) => p.rows === 'all' || a.active)
          .map((a) => ({
            id: a.id,
            kind: 'data' as const,
            cells: {
              name: a.code ? `${a.code} ${a.name}` : a.name,
              type: a.accountType,
              detail: a.detailType ?? '',
              description: a.description,
              balance: a.balanceSheet && a.balance !== null ? formatMoney(a.balance) : '',
            },
          })),
      };
    }
  }
}

interface SavedReportRaw {
  id: number;
  name: string;
  reportType: string;
  options?: Record<string, unknown> | string | null;
  createdBy?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  groupId?: number | null;
  shared?: boolean | number | null;
}

const mapSaved = (r: SavedReportRaw): SavedReport => {
  let options: Record<string, unknown> = {};
  if (typeof r.options === 'string') {
    try {
      options = JSON.parse(r.options) as Record<string, unknown>;
    } catch {
      options = {};
    }
  } else if (r.options) options = r.options;
  return {
    id: String(r.id),
    name: r.name,
    reportType: r.reportType,
    options,
    createdAt: r.createdAt ?? null,
    groupId: r.groupId ?? null,
    shared: r.shared === undefined || r.shared === null ? true : Boolean(r.shared),
  };
};

const unwrapList = (raw: unknown): SavedReportRaw[] => {
  if (Array.isArray(raw)) return raw as SavedReportRaw[];
  const o = raw as Record<string, unknown>;
  for (const k of ['data', 'savedReports', 'reports'])
    if (Array.isArray(o?.[k])) return o[k] as SavedReportRaw[];
  return [];
};

const unwrapOne = (raw: unknown): SavedReportRaw => {
  const o = raw as Record<string, unknown>;
  return (o && typeof o === 'object' && 'data' in o ? o.data : o) as SavedReportRaw;
};

export async function listSavedReports(): Promise<SavedReport[]> {
  return unwrapList(await request<unknown>('GET', '/api/ob/saved-reports')).map(mapSaved);
}

export async function saveReport(id: string | null, input: SavedReportInput): Promise<{ id: string }> {
  const body = { name: input.name, reportType: input.reportType, options: input.options };
  const raw = id
    ? await request<unknown>('PUT', '/api/ob/saved-reports/{id}', { path: { id }, body })
    : await request<unknown>('POST', '/api/ob/saved-reports', { body });
  const saved = unwrapOne(raw);
  return { id: String(saved?.id ?? id ?? '') };
}

export async function deleteSavedReport(id: string): Promise<void> {
  await request<unknown>('DELETE', '/api/ob/saved-reports/{id}', { path: { id } });
}
