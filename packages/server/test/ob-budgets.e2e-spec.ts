import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

// Evenbooks M7.4c: budgets grid, roll-up into budget_entries (AR5), copy,
// subdivision lock, and Budget vs. actuals tied to the Profit and Loss.

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const YEAR = 2035;
let expenseAccountId: number;
let budgetId: number;

const flat = (rows: any[]): any[] =>
  rows.flatMap((r) => [r, ...flat(r.children ?? [])]);

describe('M7.4c budgets (e2e)', () => {
  beforeAll(async () => {
    const account = await authed(api().post('/accounts')).send({
      name: `M7.4c expense ${Date.now()}-${faker.string.alphanumeric({ length: 4 })}`,
      accountType: 'expense',
    });
    expect(account.status).toBe(201);
    expenseAccountId = account.body.id;

    // Actual: 120.00 on this expense in Feb of the budget year.
    const journal = await authed(api().post('/manual-journals')).send({
      date: `${YEAR}-02-10`,
      reference: faker.string.uuid(),
      journalNumber: faker.string.uuid(),
      publish: true,
      entries: [
        { index: 1, debit: 120, credit: 0, accountId: expenseAccountId },
        { index: 2, debit: 0, credit: 120, accountId: 1003 },
      ],
    });
    expect(journal.status).toBe(201);
  });

  it('creates a quarterly budget and splits a quarter evenly to cents', async () => {
    const created = await authed(api().post('/ob/budgets')).send({
      name: `M7.4c ${faker.string.alphanumeric({ length: 6 })}`,
      fiscalYear: YEAR,
      interval: 'quarter',
      subdivideBy: 'none',
    });
    expect(created.status).toBe(201);
    budgetId = created.body.budget.id;
    expect(created.body.budget.interval).toBe('quarter');

    const quarter = created.body.budget.from_date;
    const saved = await authed(api().put(`/ob/budgets/${budgetId}/grid`)).send({
      cells: [{ accountId: expenseAccountId, period: quarter, amount: '100' }],
    });
    expect(saved.status).toBe(200);
    const row = saved.body.accounts.find((a: any) => a.id === expenseAccountId);
    expect(row.total).toBe(100);
    expect(row.cells[quarter]).toBe(100);

    // AR5: upstream budget_entries hold 33.33 / 33.33 / 33.34.
    const upstream = await authed(api().get(`/budgets/${budgetId}`));
    expect(upstream.status).toBe(200);
    const entries = (
      upstream.body.entries ??
      upstream.body.budget?.entries ??
      []
    )
      .filter((e: any) => (e.account_id ?? e.accountId) === expenseAccountId)
      .map((e: any) => Number(e.amount))
      .sort();
    expect(entries).toEqual([33.33, 33.33, 33.34]);
  });

  it('refuses a non-P&L account and an unknown period', async () => {
    const bad = await authed(api().put(`/ob/budgets/${budgetId}/grid`)).send({
      cells: [{ accountId: 1003, period: `${YEAR}-01-01`, amount: 5 }],
    });
    expect(bad.status).toBe(400);
    const period = await authed(api().put(`/ob/budgets/${budgetId}/grid`)).send(
      {
        cells: [
          { accountId: expenseAccountId, period: `${YEAR}-02-01`, amount: 5 },
        ],
      },
    );
    expect(period.status).toBe(400);
  });

  it('locks the subdivision once the budget has amounts', async () => {
    const res = await authed(api().put(`/ob/budgets/${budgetId}`)).send({
      subdivideBy: 'customer',
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('BUDGET_SUBDIVISION_LOCKED');
  });

  it('budget vs actuals: Actual equals the P&L for the same period', async () => {
    const bva = await authed(
      api().get(
        `/ob/reports/budget-vs-actuals?budgetId=${budgetId}&columns=quarters&basis=accrual`,
      ),
    );
    expect(bva.status).toBe(200);
    const row = flat(bva.body.rows).find(
      (r: any) => r.id === `account_${expenseAccountId}`,
    );
    expect(row.cells.total__budget).toBe(100);
    expect(row.cells.total__actual).toBe(120);
    expect(row.cells.total__over).toBe(20);
    expect(row.cells.total__pct).toBe(120);

    // Total actual = the P&L for the budget year (the invariant script checks the full tie-out).
    const pnl = await authed(
      api().get(
        `/ob/reports/transactions?fromDate=${YEAR}-01-01&toDate=${YEAR}-12-31&basis=accrual&groupBy=none&accountIds=${expenseAccountId}`,
      ),
    );
    expect(pnl.status).toBe(200);
    const grand = pnl.body.rows.find((r: any) => r.row_type === 'grand_total');
    expect(Math.abs(grand.cells.amount)).toBe(row.cells.total__actual);

    const overview = await authed(
      api().get(
        `/ob/reports/budget-overview?budgetId=${budgetId}&columns=months`,
      ),
    );
    expect(overview.status).toBe(200);
    const ov = flat(overview.body.rows).find(
      (r: any) => r.id === `account_${expenseAccountId}`,
    );
    expect(ov.cells.total).toBe(100);
    expect(ov.cells[`m_${YEAR}_03`]).toBe(33.34);
  });

  it('copies a budget into another fiscal year with its amounts', async () => {
    const copy = await authed(api().post(`/ob/budgets/${budgetId}/copy`)).send({
      name: `M7.4c copy ${faker.string.alphanumeric({ length: 6 })}`,
      fiscalYear: YEAR + 1,
    });
    expect(copy.status).toBe(201);
    const grid = await authed(
      api().get(`/ob/budgets/${copy.body.budget.id}/grid`),
    );
    const row = grid.body.accounts.find((a: any) => a.id === expenseAccountId);
    expect(row.total).toBe(100);
    expect(grid.body.budget.fiscal_year).toBe(YEAR + 1);
  });

  it('pre-fills from last year actuals', async () => {
    const res = await authed(api().post('/ob/budgets/prefill')).send({
      fiscalYear: YEAR + 1,
      sourceYear: YEAR,
    });
    expect(res.status).toBe(201);
    const cell = res.body.cells.find(
      (c: any) =>
        c.account_id === expenseAccountId && c.month === `${YEAR + 1}-02-01`,
    );
    expect(cell.amount).toBe(120);
  });

  it('deleting a budget removes it from the list', async () => {
    const del = await authed(api().delete(`/ob/budgets/${budgetId}`));
    expect(del.status).toBe(200);
    const list = await authed(api().get('/ob/budgets'));
    expect(list.body.budgets.some((b: any) => b.id === budgetId)).toBe(false);
  });
});
