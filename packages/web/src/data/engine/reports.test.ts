import { AUDIT_LOG_REPORT_KEY } from '@/features/audit-log/audit-log-model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { REPORTS } from '@/features/reports/catalog';
import { VENDOR_1099_REPORT_KEYS } from '@/features/vendor-1099/Vendor1099ReportPage';
import { MILEAGE_REPORT_KEY } from '@/features/mileage/MileageDeductionReportPage';
import { REALIZED_REPORT_KEY, UNREALIZED_REPORT_KEY } from '@/features/fx-revaluation/GainLossReportPages';
import { accountDrillFor, mapDimensionReport, reportPlan, withAgingForeign } from './reports';
import { AGING_FX_FILTER_NOTICE, AGING_FX_TOO_MANY_NOTICE } from '@/features/reports/aging-fx';
import { engineSource } from './index';

const P = { from: '2026-01-01', to: '2026-06-30', basis: 'cash' as const, rows: 'active' as const };

describe('reportPlan', () => {
  it('has a plan for every available catalogue report and none for the unavailable ones', () => {
    // The 1099 reports (M7-3a) are available but ReportRoute opens them on their own screen
    // (Vendor1099ReportPage, backed by /api/ob/vendor-1099), never the engine-plan viewer, so they have no plan.
    // Mileage Deduction (M7-3d) and the Audit Log (M8 P9a) likewise have their own screens.
    // So do the M8-FX gain/loss reports (features/fx-revaluation).
    const ownScreen = new Set<string>([
      ...VENDOR_1099_REPORT_KEYS,
      MILEAGE_REPORT_KEY,
      AUDIT_LOG_REPORT_KEY,
      REALIZED_REPORT_KEY,
      UNREALIZED_REPORT_KEY,
    ]);
    for (const r of REPORTS) {
      const expected = r.available && !ownScreen.has(r.key);
      expect(Boolean(reportPlan(r.key, P)), r.key).toBe(expected);
    }
  });

  it('lists every own-screen 1099 report in the catalogue as available', () => {
    for (const key of VENDOR_1099_REPORT_KEYS) {
      expect(REPORTS.find((r) => r.key === key)?.available, key).toBe(true);
    }
  });

  it('reads the engine P&L with period, basis, rows and Class/Location filters', () => {
    const plan = reportPlan('profit-and-loss', {
      ...P,
      rows: 'nonzero',
      classIds: ['3', '4'],
      locationIds: ['9'],
    });
    expect(plan).toMatchObject({
      kind: 'engine',
      path: '/api/reports/profit-loss-sheet',
      query: {
        fromDate: '2026-01-01',
        toDate: '2026-06-30',
        basis: 'cash',
        classIds: '3,4',
        locationIds: '9',
        noneZero: true,
      },
      drill: { columns: 'first', periodStart: true },
    });
  });

  it('maps the P&L variants to the engine column options', () => {
    expect(reportPlan('profit-and-loss-by-month', P)).toMatchObject({
      query: { displayColumnsType: 'date_periods', displayColumnsBy: 'month' },
      drill: { columns: 'last' },
    });
    expect(reportPlan('quarterly-profit-and-loss', P)).toMatchObject({
      query: { displayColumnsBy: 'quarter' },
    });
    expect(reportPlan('profit-and-loss-comparison', P)).toMatchObject({ query: { previousYear: true } });
    expect(reportPlan('profit-and-loss-percent-of-income', P)).toMatchObject({
      query: { percentageIncome: true },
    });
    expect(reportPlan('profit-and-loss-by-class', P)).toEqual({
      kind: 'dimension',
      query: { dimension: 'class', fromDate: '2026-01-01', toDate: '2026-06-30', basis: 'cash' },
    });
  });

  it('uses the Evenbooks reports for detail, contact and open-document reports', () => {
    expect(reportPlan('profit-and-loss-by-customer', P)).toMatchObject({
      kind: 'ob',
      path: '/api/ob/reports/profit-loss-by-contact',
      query: { contactKind: 'customer', basis: 'cash' },
    });
    expect(reportPlan('balance-sheet-detail', P)).toMatchObject({
      path: '/api/ob/reports/transactions',
      query: { accountScope: 'balance_sheet', groupBy: 'account', openingBalance: true },
    });
    expect(reportPlan('collections', { ...P, contactIds: ['7'] })).toMatchObject({
      path: '/api/ob/reports/open-documents',
      query: {
        type: 'invoice',
        groupBy: 'contact',
        overdueOnly: true,
        asDate: '2026-06-30',
        contactIds: '7',
      },
    });
    expect(reportPlan('unpaid-bills', P)).toMatchObject({ query: { type: 'bill', groupBy: 'contact' } });
    expect(reportPlan('expenses-by-vendor-summary', P)).toMatchObject({
      path: '/api/ob/reports/contact-summary',
      query: { kind: 'expenses_by_vendor' },
    });
    expect(reportPlan('ar-aging-summary', { ...P, contactIds: ['1', '2'] })).toMatchObject({
      path: '/api/reports/receivable-aging-summary',
      query: { asDate: '2026-06-30', customersIds: '1,2' },
    });
  });

  it('passes a drill query through as-is (arrays comma-joined)', () => {
    const plan = reportPlan('transaction-detail-by-account', {
      ...P,
      drill: { accountIds: ['12'], toDate: '2026-03-31', basis: 'accrual', trackingOptionIds: [5] },
    });
    expect(plan).toEqual({
      kind: 'ob',
      path: '/api/ob/reports/transactions',
      query: { accountIds: '12', toDate: '2026-03-31', basis: 'accrual', trackingOptionIds: '5' },
    });
  });
});

describe('reportPlan display columns by', () => {
  it('maps date columns to engine periods and customer/class/location columns to their reports', () => {
    expect(reportPlan('profit-and-loss', { ...P, columns: 'months' })).toMatchObject({
      kind: 'engine',
      query: { displayColumnsType: 'date_periods', displayColumnsBy: 'month' },
      drill: { columns: 'last' },
    });
    expect(reportPlan('balance-sheet', { ...P, columns: 'years' })).toMatchObject({
      kind: 'engine',
      path: '/api/reports/balance-sheet',
      query: { displayColumnsType: 'date_periods', displayColumnsBy: 'year' },
    });
    expect(reportPlan('profit-and-loss', { ...P, columns: 'customers' })).toMatchObject({
      kind: 'ob',
      path: '/api/ob/reports/profit-loss-by-contact',
    });
    expect(reportPlan('profit-and-loss', { ...P, columns: 'classes' })).toMatchObject({
      kind: 'dimension',
      query: { dimension: 'class' },
    });
    const total = reportPlan('profit-and-loss', { ...P, columns: 'total' });
    expect(total?.kind === 'engine' && 'displayColumnsType' in total.query).toBe(false);
  });
});

describe('reportPlan filters reach the engine', () => {
  const F = { ...P, classIds: ['3'], locationIds: ['9'] };

  it('A/R and A/P aging summaries pass Class/Location', () => {
    expect(reportPlan('ar-aging-summary', F)).toMatchObject({ query: { classIds: '3', locationIds: '9' } });
    expect(reportPlan('ap-aging-summary', F)).toMatchObject({ query: { classIds: '3', locationIds: '9' } });
  });

  it('P&L by classes / locations / customers keeps the other filters and the rows option', () => {
    expect(reportPlan('profit-and-loss', { ...F, columns: 'classes' })).toMatchObject({
      kind: 'dimension',
      query: { dimension: 'class', locationIds: '9', classIds: '3' },
    });
    expect(reportPlan('profit-and-loss', { ...F, columns: 'locations' })).toMatchObject({
      kind: 'dimension',
      query: { dimension: 'location', classIds: '3', locationIds: '9' },
    });
    expect(reportPlan('profit-and-loss', { ...F, rows: 'nonzero', columns: 'customers' })).toMatchObject({
      kind: 'ob',
      query: { classIds: '3', locationIds: '9', showRows: 'nonzero' },
    });
  });

  it('Invoice List and Bill Payment List pass Class/Location', () => {
    expect(reportPlan('invoice-list', F)).toMatchObject({ query: { classIds: '3', locationIds: '9' } });
    expect(reportPlan('bill-payment-list', F)).toMatchObject({ query: { classIds: '3', locationIds: '9' } });
  });

  it('Customer / Vendor Balance Detail read the A/R / A/P ledger per contact, all dates through the as-of date', () => {
    const ar = reportPlan('customer-balance-detail', { ...P, contactIds: ['7'] });
    expect(ar).toMatchObject({
      kind: 'ob',
      path: '/api/ob/reports/transactions',
      query: {
        accountTypes: 'accounts-receivable',
        contactKind: 'customer',
        contactIds: '7',
        groupBy: 'contact',
        toDate: '2026-06-30',
        basis: 'accrual',
      },
    });
    expect(ar?.kind === 'ob' && ar.query.fromDate).toBeFalsy();
    expect(reportPlan('vendor-balance-detail', P)).toMatchObject({
      query: { accountTypes: 'accounts-payable', contactKind: 'vendor', groupBy: 'contact' },
    });
  });
});

describe('accountDrillFor', () => {
  it('drills P&L cells with the report period and filters, balance sheet cells as of the end date', () => {
    const pnl = reportPlan('profit-and-loss', { ...P, classIds: ['3'] });
    const bs = reportPlan('balance-sheet', P);
    if (pnl?.kind !== 'engine' || bs?.kind !== 'engine') throw new Error('engine plans expected');
    expect(accountDrillFor(pnl)?.('41', ['c1', 'c2'])).toEqual({
      c1: {
        accountIds: ['41'],
        fromDate: '2026-01-01',
        toDate: '2026-06-30',
        basis: 'cash',
        classIds: ['3'],
      },
    });
    expect(accountDrillFor(bs)?.('10', ['c1'])).toEqual({
      c1: { accountIds: ['10'], toDate: '2026-06-30', basis: 'cash' },
    });
  });
});

describe('mapDimensionReport', () => {
  const account = (id: number, name: string, depth: number, events: number, total: number) => ({
    id,
    name,
    nodeType: 'ACCOUNT',
    depth,
    values: { option5: events, total },
  });
  const columns = [
    { key: 'option_5', label: 'Events', optionId: 5 },
    { key: 'total', label: 'Total' },
  ];

  it("shows a parent account's own amount on its row and the rolled-up sum on its Total row", () => {
    const t = mapDimensionReport({
      title: 'P&L by Class',
      categoryId: 2,
      columns,
      rows: [
        account(1, 'Sales', 0, 0.3, 150),
        account(2, 'Online', 1, 0.1, 50),
        account(3, 'Web', 2, 0.1, 20),
        account(4, 'Retail', 1, 0.2, 40),
      ],
    });
    const [sales] = t.rows;
    const [online] = sales?.children ?? [];
    expect(sales?.cells).toEqual({ name: 'Sales', option5: 0, total: 60 });
    expect(sales?.drill?.total?.accountIds).toEqual(['1']);
    expect(online?.cells).toEqual({ name: 'Online', option5: 0, total: 30 });
    expect(sales?.children?.at(-1)?.cells).toEqual({ name: 'Total Sales', option5: 0.3, total: 150 });
  });

  it('leaves the parent row blank when nothing is posted to the parent itself', () => {
    const t = mapDimensionReport({
      title: 'P&L by Class',
      categoryId: 2,
      columns,
      rows: [account(1, 'Sales', 0, 0.3, 0.3), account(2, 'A', 1, 0.1, 0.1), account(3, 'B', 1, 0.2, 0.2)],
    });
    expect(t.rows[0]?.cells).toEqual({ name: 'Sales' });
  });

  it('nests flat rows by depth, adds section totals and drills option and Not specified columns', () => {
    const t = mapDimensionReport({
      title: 'Profit and Loss by Class',
      categoryId: 2,
      columns: [
        { key: 'option_5', label: 'Events', optionId: 5 },
        { key: 'not_specified', label: 'Not specified', optionId: null },
        { key: 'total', label: 'Total' },
      ],
      query: { fromDate: '2026-01-01', toDate: '2026-06-30', basis: 'accrual' },
      rows: [
        {
          id: 'INCOME',
          name: 'Income',
          nodeType: 'ACCOUNTS',
          depth: 0,
          values: { option5: 100, notSpecified: 20, total: 120 },
        },
        {
          id: 41,
          name: 'Sales',
          nodeType: 'ACCOUNT',
          depth: 1,
          values: { option5: 100, notSpecified: 20, total: 120 },
        },
        {
          id: 'NET_INCOME',
          name: 'Net Income',
          nodeType: 'EQUATION',
          depth: 0,
          values: { option5: 100, notSpecified: 20, total: 120 },
        },
      ],
    });
    expect(t.columns.map((c) => c.key)).toEqual(['name', 'option5', 'notSpecified', 'total']);
    const [income, net] = t.rows;
    expect(income?.kind).toBe('section');
    expect(income?.children?.map((r) => [r.kind, r.cells.name, r.cells.total])).toEqual([
      ['data', 'Sales', 120],
      ['total', 'Total Income', 120],
    ]);
    expect(income?.children?.[0]?.drill).toEqual({
      option5: {
        accountIds: ['41'],
        fromDate: '2026-01-01',
        toDate: '2026-06-30',
        basis: 'accrual',
        trackingOptionIds: [5],
      },
      notSpecified: {
        accountIds: ['41'],
        fromDate: '2026-01-01',
        toDate: '2026-06-30',
        basis: 'accrual',
        trackingUnassignedCategoryIds: [2],
      },
      total: { accountIds: ['41'], fromDate: '2026-01-01', toDate: '2026-06-30', basis: 'accrual' },
    });
    expect(net?.kind).toBe('total');
  });
});

describe('engine report calls', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('asks upstream statements for json+table and adds account drills', async () => {
    const calls = stubEngine((req) => {
      if (new URL(req.url).pathname !== '/api/reports/profit-loss-sheet') return undefined;
      expect(req.headers.get('accept')).toBe('application/json+table');
      return {
        body: {
          table: {
            columns: [
              { key: 'name', label: 'Account' },
              { key: 'total', label: 'Total' },
            ],
            rows: [
              {
                id: 'INCOME',
                row_types: ['ACCOUNTS'],
                cells: [{ value: 'Income' }, { value: '' }],
                children: [
                  { id: 41, row_types: ['ACCOUNT'], cells: [{ value: 'Sales' }, { value: '$120.00' }] },
                ],
              },
            ],
          },
        },
      };
    });
    const t = await engineSource.report('profit-and-loss', 'Profit and Loss', P);
    expect(calls[0]?.search).toContain('basis=cash');
    const sales = t.rows[0]?.children?.[0];
    expect(sales?.cells).toEqual({ c0: 'Sales', c1: '$120.00' });
    expect(sales?.drill?.c1).toMatchObject({ accountIds: ['41'], fromDate: '2026-01-01' });
  });

  it('lists, creates and deletes saved reports', async () => {
    const calls = stubEngine((req) => {
      const key = `${req.method} ${new URL(req.url).pathname}`;
      if (key === 'GET /api/ob/saved-reports')
        return {
          body: [
            {
              id: 3,
              name: 'Q1 P&L',
              report_type: 'profit-and-loss',
              options: '{"period":"last_quarter"}',
              created_at: '2026-04-01 10:00:00',
            },
            {
              id: 5,
              name: 'Private AR',
              report_type: 'ar-aging-summary',
              options: null,
              created_at: null,
              group_id: 7,
              shared: 0,
            },
          ],
        };
      if (key === 'POST /api/ob/saved-reports')
        return { body: { id: 4, name: 'X', report_type: 'balance-sheet' } };
      if (key === 'DELETE /api/ob/saved-reports/3') return { body: { id: 3 } };
      return undefined;
    });
    expect(await engineSource.savedReports()).toEqual([
      {
        id: '3',
        name: 'Q1 P&L',
        reportType: 'profit-and-loss',
        options: { period: 'last_quarter' },
        createdAt: '2026-04-01 10:00:00',
        groupId: null,
        shared: true,
      },
      {
        id: '5',
        name: 'Private AR',
        reportType: 'ar-aging-summary',
        options: {},
        createdAt: null,
        groupId: 7,
        shared: false,
      },
    ]);
    expect(
      await engineSource.saveReport(null, {
        name: 'X',
        reportType: 'balance-sheet',
        options: { basis: 'cash' },
      }),
    ).toEqual({ id: '4' });
    expect(calls[1]?.body).toEqual({ name: 'X', reportType: 'balance-sheet', options: { basis: 'cash' } });
    await engineSource.deleteReport('3');
    expect(calls[2]?.method).toBe('DELETE');
  });
});

describe('sales tax liability (C2)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('plans the C2 endpoint with snake_case query keys', () => {
    expect(reportPlan('sales-tax-liability', P)).toEqual({
      kind: 'salesTax',
      query: { from_date: '2026-01-01', to_date: '2026-06-30', basis: 'cash' },
    });
  });

  it('maps agencies, rates, unassigned tax and totals; totals tie to the ledger notice', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/sales-tax/liability'
        ? {
            body: {
              from_date: '2026-01-01',
              to_date: '2026-06-30',
              basis: 'cash',
              agency_id: null,
              agencies: [
                {
                  agency_id: 1,
                  agency_name: 'State',
                  collected: 62.5,
                  adjusted: 0,
                  paid: 62.5,
                  owed: 0,
                  rates: [{ tax_rate_id: 10, name: 'State', rate: 6.25, collected: 62.5 }],
                },
              ],
              unassigned: {
                collected: 15,
                other: 4,
                owed: 19,
                rates: [{ tax_rate_id: 12, name: 'City', rate: 1.5, collected: 15 }],
              },
              totals: { collected: 77.5, adjusted: 0, paid: 62.5, owed: 19 },
              ledger_balance: 19,
            },
          }
        : undefined,
    );
    const t = await engineSource.report('sales-tax-liability', 'Sales Tax Liability Report', P);
    expect(calls[0]?.search).toBe('?from_date=2026-01-01&to_date=2026-06-30&basis=cash');
    expect(t.rows.map((r) => [r.kind, r.cells.name])).toEqual([
      ['section', 'State'],
      ['section', 'No agency assigned'],
      ['grand_total', 'TOTAL'],
    ]);
    expect(t.rows[0]?.children?.map((r) => r.cells.name)).toEqual(['State (6.25%)', 'Total State']);
    expect(t.rows[1]?.children?.map((r) => r.cells.owed)).toEqual([null, null, 19]);
    expect(t.rows[2]?.cells).toMatchObject({ collected: 77.5, paid: 62.5, owed: 19 });
    expect(t.notice).toContain('19.00');
  });

  it('shows a notice instead of an error while the server has no sales tax module (404)', async () => {
    stubEngine(() => undefined);
    const t = await engineSource.report('sales-tax-liability', 'Sales Tax Liability Report', P);
    expect(t.rows).toEqual([]);
    expect(t.notice).toMatch(/not available on this server yet/);
  });

  it('still surfaces other errors', async () => {
    stubEngine(() => ({ status: 500, body: { message: 'boom' } }));
    await expect(engineSource.report('sales-tax-liability', 'S', P)).rejects.toBeTruthy();
  });
});

describe('aging summary foreign balance (M8-FX slice 4)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });
  const agingTable = {
    title: 'A/R Aging Summary',
    columns: [
      { key: 'c0', label: '', type: 'text' as const },
      { key: 'c1', label: 'Total', type: 'money' as const },
    ],
    rows: [{ id: 'a', kind: 'data' as const, cells: { c0: 'Konditorei Abendrot', c1: '720.00' } }],
  };
  const invoice = (id: number, customerId: number, dueAmount: number, currency?: string) => ({
    id,
    invoice_no: `INV-${id}`,
    customer_id: customerId,
    invoice_date: '2026-11-01',
    due_date: '2026-12-01',
    total: dueAmount,
    due_amount: dueAmount,
    payment_amount: 0,
    is_delivered: true,
    ...(currency ? { currency_code: currency, exchange_rate: 1.2 } : {}),
  });
  const route = (pages: unknown[][]) =>
    routePages((page) => ({ data: pages[page - 1] ?? [], pagination: { total: pages.flat().length } }));
  const routePages = (invoicePage: (page: number) => unknown) =>
    stubEngine((req) => {
      const url = new URL(req.url);
      switch (url.pathname) {
        case '/api/ob/fx/settings':
          return { body: { enabled: true, base_currency: 'USD', in_use: true } };
        case '/api/customers':
          return {
            body: {
              data: url.searchParams.get('inactive_mode')
                ? []
                : [
                    { id: 1, display_name: 'Konditorei Abendrot', currency_code: 'EUR', active: true },
                    { id: 2, display_name: 'Harbor Supply', currency_code: 'USD', active: true },
                  ],
            },
          };
        case '/api/sale-invoices':
          return { body: invoicePage(Number(url.searchParams.get('page') ?? 1)) };
        case '/api/payments-received':
          return { body: { data: [] } };
        case '/api/organization/current':
          return { body: { metadata: { base_currency: 'USD' } } };
        default:
          return undefined;
      }
    });

  it('reads every page of invoices, not just the newest 1,000', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => invoice(i + 10, 2, 10));
    const calls = route([page1, [invoice(5000, 1, 600, 'EUR')]]);
    const out = await withAgingForeign('ar-aging-summary', agingTable, { asDate: '2026-11-30' });
    expect(out.rows[0]!.cells.foreignBalance).toBe('600.00 EUR');
    const pages = calls
      .filter((c) => c.path === '/api/sale-invoices')
      .map((c) => new URLSearchParams(c.search).get('page'));
    expect(pages).toContain('2');
  });

  it('leaves the column off with a notice while a Class or Location filter is on', async () => {
    const calls = route([[invoice(1, 1, 600, 'EUR')]]);
    const out = await withAgingForeign('ar-aging-summary', agingTable, {
      asDate: '2026-11-30',
      classIds: '3',
    });
    expect(out.columns.map((c) => c.key)).toEqual(['c0', 'c1']);
    expect(out.notice).toBe(AGING_FX_FILTER_NOTICE);
    expect(calls.some((c) => c.path === '/api/sale-invoices')).toBe(false);
  });

  const invoicePages = (calls: { path: string; search: string }[]) =>
    calls
      .filter((c) => c.path === '/api/sale-invoices')
      .map((c) => new URLSearchParams(c.search).get('page'));

  it('keeps reading past a short page while the reported total says there is more', async () => {
    // The engine sends 500 rows a page although 1,000 were asked for; the total says 501.
    const page1 = Array.from({ length: 500 }, (_, i) => invoice(i + 10, 2, 10));
    const calls = routePages((page) => ({
      data: page === 1 ? page1 : page === 2 ? [invoice(5000, 1, 600, 'EUR')] : [],
      pagination: { total: 501 },
    }));
    const out = await withAgingForeign('ar-aging-summary', agingTable, { asDate: '2026-11-30' });
    expect(out.rows[0]!.cells.foreignBalance).toBe('600.00 EUR');
    expect(invoicePages(calls)).toContain('2');
    expect(invoicePages(calls)).not.toContain('3');
  });

  it('without pagination meta, reads until an empty page', async () => {
    const calls = routePages((page) => ({
      data: page === 1 ? [invoice(1, 2, 10)] : page === 2 ? [invoice(2, 1, 600, 'EUR')] : [],
    }));
    const out = await withAgingForeign('ar-aging-summary', agingTable, { asDate: '2026-11-30' });
    expect(out.rows[0]!.cells.foreignBalance).toBe('600.00 EUR');
    expect(invoicePages(calls)).toContain('3');
  });

  it('stops after 50 pages (50,000 rows) and says why the column is missing', async () => {
    // One row a page and a total that never runs out: the reader gives up at its cap.
    const calls = routePages((page) => ({
      data: [invoice(page, 1, 10, 'EUR')],
      pagination: { total: 60_000 },
    }));
    const out = await withAgingForeign('ar-aging-summary', agingTable, { asDate: '2026-11-30' });
    expect(out.notice).toBe(AGING_FX_TOO_MANY_NOTICE);
    expect(out.columns.map((c) => c.key)).toEqual(['c0', 'c1']);
    expect(Math.max(...invoicePages(calls).map(Number))).toBe(50);
  });
});
