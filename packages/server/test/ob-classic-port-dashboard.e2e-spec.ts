// Evenbooks M8 step 5 (design/m8-classic-e2e-port.md): the dashboard endpoints that only the classic
// `e2e/dashboard-cash-flow.spec.ts`, `dashboard-net-profit.spec.ts` and `dashboard-income-expenses.spec.ts` checked
// (GET /dashboard/cash-flow, /dashboard/net-profit, /dashboard/income-and-expenses). Same journals and the same
// assertions, measured as changes against a baseline so other specs' data in the shared company does not matter.
import request = require('supertest');
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { getBaseCurrency } from './_utils/gl';

const api = () => request(app.getHttpServer());
const as = (r: request.Test) =>
  r
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);

type Entry = { accountId: number; debit?: number; credit?: number };
let accounts: { id: number; name: string }[] = [];
let baseCurrency = '';

const accountId = (name: string) => {
  const account = accounts.find((a) => a.name === name);
  if (!account) throw new Error(`Missing account ${name}`);
  return account.id;
};

const postJournal = async (
  prefix: string,
  index: number,
  date: string,
  entries: Entry[],
) => {
  const res = await as(api().post('/manual-journals')).send({
    date,
    journalNumber: `${prefix}-${index + 1}`,
    publish: true,
    entries: entries.map((e, i) => ({
      index: i + 1,
      debit: e.debit ?? 0,
      credit: e.credit ?? 0,
      accountId: e.accountId,
    })),
  });
  expect(res.status).toBe(201);
};

const get = async (path: string, query: Record<string, string>) => {
  const res = await as(api().get(path)).query(query);
  expect(res.status).toBe(200);
  return res.body;
};

const netIncome = async (query: Record<string, string>) => {
  const report = await get('/reports/profit-loss-sheet', query);
  const row = report.data.find((r: { id: string }) => r.id === 'NET_INCOME');
  return Number(row.total.amount);
};

describe('Dashboard widgets, classic-only behaviour (e2e)', () => {
  beforeAll(async () => {
    const res = await as(api().get('/accounts?structure=flat'));
    expect(res.status).toBe(200);
    accounts = res.body.accounts;
    baseCurrency = await getBaseCurrency();
  });

  it('cash flow counts cash in and out for the dates and leaves out internal bank transfers', async () => {
    const query = { from_date: '2026-04-01', to_date: '2026-04-04' };
    const baseline = await get('/dashboard/cash-flow', query);
    const checking = accountId('Bank Account');
    const savings = accountId('Saving Bank Account');
    const equity = accountId('Opening Balance Equity');
    const rent = accountId('Rent');
    const prefix = `PORT-CASH-FLOW-${Date.now()}`;
    const journals = [
      { date: '2026-03-31', debit: checking, credit: equity, amount: 200 },
      { date: '2026-04-02', debit: checking, credit: equity, amount: 100 },
      { date: '2026-04-02', debit: rent, credit: checking, amount: 40 },
      // Checking to savings: a transfer between cash accounts, neither in nor out.
      { date: '2026-04-02', debit: savings, credit: checking, amount: 30 },
      { date: '2026-04-05', debit: checking, credit: equity, amount: 999 },
    ];
    for (const [i, j] of journals.entries()) {
      await postJournal(prefix, i, j.date, [
        { accountId: j.debit, debit: j.amount },
        { accountId: j.credit, credit: j.amount },
      ]);
    }

    const cashFlow = await get('/dashboard/cash-flow', query);
    expect(cashFlow.opening_balance - baseline.opening_balance).toBeCloseTo(
      200,
    );
    expect(cashFlow.cash_in - baseline.cash_in).toBeCloseTo(100);
    expect(cashFlow.cash_out - baseline.cash_out).toBeCloseTo(40);
    expect(cashFlow.net_change - baseline.net_change).toBeCloseTo(60);
    expect(cashFlow.currency_code).toBe(baseCurrency);
    expect(cashFlow.formatted_from_date).toBe('01 Apr 2026');
    expect(cashFlow.formatted_to_date).toBe('04 Apr 2026');
    expect(cashFlow.opening_balance_point).toMatchObject({
      date: '2026-04-01',
      balance: cashFlow.opening_balance,
      formatted_axis_date: 'Apr 1',
      formatted_date: 'Apr 1, 2026',
    });
    const closing = cashFlow.history.at(-1);
    expect(closing.balance - baseline.history.at(-1).balance).toBeCloseTo(260);
    expect(closing).toMatchObject({
      date: '2026-04-04',
      formatted_axis_date: 'Apr 4',
      formatted_date: 'Apr 4, 2026',
    });
  });

  it('net profit reports the period, each comparison period and matches the P&L', async () => {
    const dates = { from_date: '2026-05-01', to_date: '2026-06-30' };
    const comparisons = [
      {
        comparison: 'previous_period',
        from: '2026-03-01',
        to: '2026-04-30',
        change: -40,
      },
      {
        comparison: 'previous_week',
        from: '2026-04-24',
        to: '2026-06-23',
        change: 210,
      },
      {
        comparison: 'previous_month',
        from: '2026-04-01',
        to: '2026-05-30',
        change: 170,
      },
      {
        comparison: 'previous_year',
        from: '2025-05-01',
        to: '2025-06-30',
        change: 80,
      },
    ];
    const profit = (comparison: string) =>
      get('/dashboard/net-profit', { ...dates, comparison });
    const baseline = [];
    for (const c of comparisons) baseline.push(await profit(c.comparison));

    const bank = accountId('Bank Account');
    const income = accountId('Sales of Product Income');
    const cost = accountId('Cost of Goods Sold');
    const rent = accountId('Rent');
    const equity = accountId('Opening Balance Equity');
    const journals: { date: string; entries: Entry[] }[] = [
      {
        date: '2026-04-10',
        entries: [
          { accountId: rent, debit: 40 },
          { accountId: bank, credit: 40 },
        ],
      },
      {
        date: '2026-05-15',
        entries: [
          { accountId: bank, debit: 810 },
          { accountId: cost, debit: 40 },
          { accountId: income, credit: 250 },
          { accountId: equity, credit: 600 },
        ],
      },
      {
        date: '2026-06-29',
        entries: [
          { accountId: rent, debit: 260 },
          { accountId: bank, credit: 260 },
        ],
      },
      {
        date: '2026-07-01',
        entries: [
          { accountId: bank, debit: 999 },
          { accountId: income, credit: 999 },
        ],
      },
      {
        date: '2025-05-11',
        entries: [
          { accountId: bank, debit: 80 },
          { accountId: income, credit: 80 },
        ],
      },
    ];
    const prefix = `PORT-NET-PROFIT-${Date.now()}`;
    for (const [i, j] of journals.entries()) {
      await postJournal(prefix, i, j.date, j.entries);
    }

    const results = [];
    for (const c of comparisons) results.push(await profit(c.comparison));
    comparisons.forEach(({ from, to, change }, i) => {
      expect(results[i].comparison_from_date).toBe(from);
      expect(results[i].comparison_to_date).toBe(to);
      expect(results[i].current - baseline[i].current).toBeCloseTo(-50);
      expect(results[i].previous - baseline[i].previous).toBeCloseTo(change);
      expect(results[i].currency_code).toBe(baseCurrency);
    });
    const monthAmount = (
      r: { history: { date: string; amount: number }[] },
      date: string,
    ) => r.history.find((p) => p.date === date)?.amount ?? 0;
    for (const [date, change] of [
      ['2026-05-01', 210],
      ['2026-06-01', -260],
    ] as const) {
      expect(
        monthAmount(results[0], date) - monthAmount(baseline[0], date),
      ).toBeCloseTo(change);
    }
    expect(results[0].current).toBeCloseTo(await netIncome(dates));
  });

  it('income and expenses total the dates by month and match the P&L', async () => {
    const query = { from_date: '2026-01-15', to_date: '2026-03-20' };
    const baseline = await get('/dashboard/income-and-expenses', query);
    const bank = accountId('Bank Account');
    const income = accountId('Sales of Product Income');
    const otherIncome = accountId('Other Income');
    const cost = accountId('Cost of Goods Sold');
    const rent = accountId('Rent');
    const otherExpenses = accountId('Other Expenses');
    const journals: { date: string; entries: Entry[] }[] = [
      {
        date: '2026-01-14',
        entries: [
          { accountId: bank, debit: 500 },
          { accountId: income, credit: 500 },
        ],
      },
      {
        date: query.from_date,
        entries: [
          { accountId: bank, debit: 1160 },
          { accountId: cost, debit: 150.25 },
          { accountId: rent, debit: 200 },
          { accountId: otherExpenses, debit: 20 },
          { accountId: income, credit: 1450.25 },
          { accountId: otherIncome, credit: 80 },
        ],
      },
      {
        date: query.to_date,
        entries: [
          { accountId: income, debit: 70 },
          { accountId: cost, credit: 25 },
          { accountId: bank, credit: 45 },
        ],
      },
      {
        date: '2026-03-21',
        entries: [
          { accountId: rent, debit: 500 },
          { accountId: bank, credit: 500 },
        ],
      },
    ];
    const prefix = `PORT-INCOME-EXPENSES-${Date.now()}`;
    for (const [i, j] of journals.entries()) {
      await postJournal(prefix, i, j.date, j.entries);
    }

    const totals = await get('/dashboard/income-and-expenses', query);
    expect(totals.currency_code).toBe(baseCurrency);
    expect(totals.income - baseline.income).toBeCloseTo(1460.25);
    expect(totals.expenses - baseline.expenses).toBeCloseTo(345.25);
    const monthly = [
      { date: '2026-01-01', income: 1530.25, expenses: 370.25 },
      { date: '2026-02-01', income: 0, expenses: 0 },
      { date: '2026-03-01', income: -70, expenses: -25 },
    ];
    const months = monthly.map((m) => m.date);
    expect(baseline.history.map((m: { date: string }) => m.date)).toEqual(
      months,
    );
    expect(totals.history.map((m: { date: string }) => m.date)).toEqual(months);
    monthly.forEach((m, i) => {
      expect(totals.history[i].income - baseline.history[i].income).toBeCloseTo(
        m.income,
      );
      expect(
        totals.history[i].expenses - baseline.history[i].expenses,
      ).toBeCloseTo(m.expenses);
    });
    expect(totals.income - totals.expenses).toBeCloseTo(await netIncome(query));
  });
});
