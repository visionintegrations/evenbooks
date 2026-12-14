import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';
import { reportPlan } from './reports';

const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

const BUDGET = {
  id: 3,
  name: 'Operating plan',
  fiscal_year: 2026,
  interval: 'quarter',
  subdivide_by: 'class',
  from_date: '2026-01-01',
  to_date: '2026-12-31',
  has_lines: true,
  created_at: '2026-12-01T10:00:00.000Z',
};

const GRID = {
  budget: BUDGET,
  subdivision_id: 11,
  subdivisions: [
    { id: 11, name: 'Retail' },
    { id: 12, name: 'Wholesale' },
  ],
  periods: [
    { key: '2026-01-01', label: 'Q1 2026', months: ['2026-01-01', '2026-02-01', '2026-03-01'] },
    { key: '2026-04-01', label: 'Q2 2026', months: ['2026-04-01', '2026-05-01', '2026-06-01'] },
  ],
  accounts: [
    {
      id: 40,
      name: 'Design fees',
      code: '4000',
      account_type: 'income',
      section: 'income',
      parent_account_id: null,
      cells: { '2026-01-01': 100, '2026-04-01': 1234.56 },
      total: 1334.56,
    },
    {
      id: 61,
      name: 'Studio rent',
      code: null,
      account_type: 'expense',
      section: 'expenses',
      parent_account_id: 60,
      cells: {},
      total: 0,
    },
  ],
};

describe('budgets on the engine', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('lists budgets: snake_case → domain', async () => {
    stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/budgets' ? { body: { budgets: [BUDGET] } } : undefined,
    );
    expect(await engineSource.budgets()).toEqual([
      {
        id: '3',
        name: 'Operating plan',
        fiscalYear: 2026,
        interval: 'quarter',
        subdivideBy: 'class',
        fromDate: '2026-01-01',
        toDate: '2026-12-31',
        hasLines: true,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    ]);
  });

  it('creates, updates, copies and deletes with snake_case bodies', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'DELETE /api/ob/budgets/3') return { body: { id: 3 } };
      if (p.startsWith('POST') || p.startsWith('PUT')) return { body: { budget: BUDGET } };
      return undefined;
    });
    await engineSource.createBudget({
      name: 'Operating plan',
      fiscalYear: 2026,
      interval: 'quarter',
      subdivideBy: 'class',
      prefillYear: 2025,
    });
    await engineSource.updateBudget('3', { name: 'Plan B' });
    await engineSource.copyBudget('3', { name: 'Plan C', fiscalYear: 2027 });
    await engineSource.deleteBudget('3');
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      [
        'POST',
        '/api/ob/budgets',
        {
          name: 'Operating plan',
          fiscal_year: 2026,
          interval: 'quarter',
          subdivide_by: 'class',
          prefill_year: 2025,
        },
      ],
      ['PUT', '/api/ob/budgets/3', { name: 'Plan B' }],
      ['POST', '/api/ob/budgets/3/copy', { name: 'Plan C', fiscal_year: 2027 }],
      ['DELETE', '/api/ob/budgets/3', undefined],
    ]);
  });

  it('reads the grid: decimals → cents, ids → strings', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/budgets/3/grid' ? { body: GRID } : undefined,
    );
    const g = await engineSource.budgetGrid('3', '12');
    expect(calls[0]?.search).toBe('?subdivision_id=12');
    expect(g.subdivisionId).toBe('11');
    expect(g.subdivisions).toEqual([
      { id: '11', name: 'Retail' },
      { id: '12', name: 'Wholesale' },
    ]);
    expect(g.periods[0]).toEqual(GRID.periods[0]);
    expect(g.accounts[0]).toEqual({
      id: '40',
      name: 'Design fees',
      code: '4000',
      accountType: 'income',
      section: 'income',
      parentAccountId: null,
      cells: { '2026-01-01': 10000, '2026-04-01': 123456 },
      total: 133456,
    });
    expect(g.accounts[1]).toMatchObject({ parentAccountId: '60', code: null, cells: {}, total: 0 });
    await engineSource.budgetGrid('3');
    expect(calls[1]?.search).toBe('');
  });

  it('saves only the changed cells with decimal amounts', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'PUT /api/ob/budgets/3/grid' ? { body: GRID } : undefined,
    );
    await engineSource.saveBudgetGrid('3', '11', [
      { accountId: '40', period: '2026-01-01', amount: 10000 },
      { accountId: '61', period: '2026-04-01', amount: 0 },
      { accountId: '61', period: '2026-01-01', amount: -1205 },
    ]);
    expect(calls[0]?.body).toEqual({
      subdivision_id: 11,
      cells: [
        { account_id: 40, period: '2026-01-01', amount: 100 },
        { account_id: 61, period: '2026-04-01', amount: 0 },
        { account_id: 61, period: '2026-01-01', amount: -12.05 },
      ],
    });
    await engineSource.saveBudgetGrid('3', null, []);
    expect(calls[1]?.body).toEqual({ subdivision_id: null, cells: [] });
  });

  it('splits saves larger than 5,000 cells into chunks', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'PUT /api/ob/budgets/3/grid' ? { body: GRID } : undefined,
    );
    const cells = Array.from({ length: 5001 }, (_, i) => ({
      accountId: String(i),
      period: '2026-01-01',
      amount: 100,
    }));
    await engineSource.saveBudgetGrid('3', null, cells);
    expect(calls.map((c) => (c.body as { cells: unknown[] }).cells.length)).toEqual([5000, 1]);
  });

  it('plans both budget reports with snake_case params', () => {
    expect(reportPlan('budget-overview', { from: '', to: '', budgetId: '3', columns: 'months' })).toEqual({
      kind: 'ob',
      path: '/api/ob/reports/budget-overview',
      query: { budget_id: '3', columns: 'months', from_date: undefined, to_date: undefined },
    });
    expect(
      reportPlan('budget-vs-actuals', {
        from: '2026-01-01',
        to: '2026-06-30',
        basis: 'cash',
        budgetId: '3',
        columns: 'years',
      }),
    ).toEqual({
      kind: 'ob',
      path: '/api/ob/reports/budget-vs-actuals',
      query: {
        budget_id: '3',
        columns: 'total',
        from_date: '2026-01-01',
        to_date: '2026-06-30',
        basis: 'cash',
      },
    });
    expect(reportPlan('budget-overview', {})).toEqual({
      kind: 'empty',
      notice: 'Choose a budget to run this report.',
    });
  });

  it('runs Budget vs. Actuals and keeps the column groups', async () => {
    stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/reports/budget-vs-actuals'
        ? {
            body: {
              title: 'Budget vs. Actuals',
              query: {},
              columns: [
                { key: 'name', label: '', type: 'text' },
                { key: 'total__budget', label: 'Budget', type: 'money', group: 'Total' },
                { key: 'total__actual', label: 'Actual', type: 'money', group: 'Total' },
                { key: 'total__over', label: 'Over budget', type: 'money', group: 'Total' },
                { key: 'total__pct', label: '% of budget', type: 'number', group: 'Total' },
              ],
              rows: [
                {
                  id: 'net',
                  row_type: 'grand_total',
                  cells: {
                    name: 'Net Income',
                    total__budget: 100,
                    total__actual: 80,
                    total__over: -20,
                    total__pct: 80,
                  },
                },
              ],
              totals: {},
            },
          }
        : undefined,
    );
    const t = await engineSource.report('budget-vs-actuals', 'Budget vs. Actuals', { budgetId: '3' });
    expect(t.columns.slice(1).map((c) => [c.label, c.group])).toEqual([
      ['Budget', 'Total'],
      ['Actual', 'Total'],
      ['Over budget', 'Total'],
      ['% of budget', 'Total'],
    ]);
    const [row] = t.rows;
    expect(row?.kind).toBe('grand_total');
    // Column keys and cell keys are camelised the same way, so they still match.
    expect(t.columns.map((c) => row?.cells[c.key])).toEqual(['Net Income', 100, 80, -20, 80]);
  });
});

describe('engine budgets: pre-fill left-overs', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('maps unassigned_total from the create response to cents', async () => {
    stubEngine((req) =>
      pathOf(req) === 'POST /api/ob/budgets'
        ? { body: { budget: BUDGET, unassigned_total: 72.5 } }
        : undefined,
    );
    const b = await engineSource.createBudget({
      name: 'Operating plan',
      fiscalYear: 2026,
      interval: 'quarter',
      subdivideBy: 'class',
      prefillYear: 2025,
    });
    expect(b.prefillUnassigned).toBe(7250);
  });
});
