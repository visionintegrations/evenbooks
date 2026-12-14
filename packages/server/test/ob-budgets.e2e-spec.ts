import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';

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

/** Signs in a new user of this organization whose role has only `permissions` (as in ob-custom-fields). */
const signInRestrictedUser = async (
  permissions: { subject: string; ability: string; value: boolean }[],
) => {
  const role = await authed(api().post('/roles')).send({
    roleName: `Budget limited ${faker.string.alphanumeric(8)}`,
    roleDescription: 'Budgets e2e: restricted role',
    permissions,
  });
  expect(role.status).toBe(201);
  const roleId = role.body.data?.id ?? role.body.id;
  const email = faker.internet.email().toLowerCase();
  const password = 'StrongPassword123!';
  await authed(api().patch('/invite')).send({ email, roleId }).expect(200);
  const invite = await app
    .get<Knex>(SystemKnexConnection)('user_invites')
    .where({ email })
    .first();
  await api()
    .post(`/invite/accept/${invite.token}`)
    .send({ firstName: 'Limited', lastName: 'User', password })
    .expect(201);
  const signin = await api().post('/auth/signin').send({ email, password });
  expect([200, 201]).toContain(signin.status);
  return (r: request.Test) =>
    r
      .set('Authorization', `Bearer ${signin.body.access_token}`)
      .set('organization-id', orgainzationId);
};

describe('M7.4c budgets (e2e)', () => {
  beforeAll(async () => {
    // The e2e shards share one organization, and the upstream budgets spec
    // ends by switching the budgeting feature off. Turn it back on here.
    await authed(api().put('/settings'))
      .send({ options: [{ group: 'features', key: 'budgeting', value: 1 }] })
      .expect(200);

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
    expect(res.body.unassigned_total).toBe(0);
  });

  it('pre-fill by customer reports the actuals that had no customer', async () => {
    // The journal above has no contact, so by customer it is Not specified.
    const res = await authed(api().post('/ob/budgets/prefill')).send({
      fiscalYear: YEAR + 1,
      sourceYear: YEAR,
      subdivideBy: 'customer',
    });
    expect(res.status).toBe(201);
    expect(
      res.body.cells.some((c: any) => c.account_id === expenseAccountId),
    ).toBe(false);
    expect(res.body.unassigned_total).toBeGreaterThanOrEqual(120);
  });

  it('widens a mid-month report range to whole months', async () => {
    const bva = await authed(
      api().get(
        `/ob/reports/budget-vs-actuals?budgetId=${budgetId}&columns=total&basis=accrual&fromDate=${YEAR}-02-15&toDate=${YEAR}-03-10`,
      ),
    );
    expect(bva.status).toBe(200);
    expect(bva.body.query.from_date).toBe(`${YEAR}-02-01`);
    expect(bva.body.query.to_date).toBe(`${YEAR}-03-31`);
    const row = flat(bva.body.rows).find(
      (r: any) => r.id === `account_${expenseAccountId}`,
    );
    // Feb + Mar of the quarter's 33.33 / 33.33 / 33.34, against the full Feb actual.
    expect(row.cells.total__budget).toBe(66.67);
    expect(row.cells.total__actual).toBe(120);
  });

  it('answers 403 on the gated paths without Customer view or P&L read', async () => {
    const customer = await authed(api().post('/customers')).send({
      displayName: `M7.4c customer ${faker.string.alphanumeric({ length: 6 })}`,
      customerType: 'business',
      currencyCode: 'USD',
    });
    expect(customer.status).toBe(201);
    const customerId = customer.body.id;
    const byCustomer = await authed(api().post('/ob/budgets')).send({
      name: `M7.4c by customer ${faker.string.alphanumeric({ length: 6 })}`,
      fiscalYear: YEAR,
      interval: 'month',
      subdivideBy: 'customer',
    });
    expect(byCustomer.status).toBe(201);
    const customerBudgetId = byCustomer.body.budget.id;

    // Full Budget access and the Budget vs. actuals report, but no Customer view and no P&L.
    const limited = await signInRestrictedUser([
      { subject: 'Budget', ability: 'View', value: true },
      { subject: 'Budget', ability: 'Create', value: true },
      { subject: 'Budget', ability: 'Edit', value: true },
      { subject: 'Budget', ability: 'Delete', value: true },
      { subject: 'Report', ability: 'read-budget-vs-actual', value: true },
    ]);

    // Sanity: the role can use an unsubdivided budget.
    const ok = await limited(api().get(`/ob/budgets/${budgetId}/grid`));
    expect(ok.status).toBe(200);

    const prefill = await limited(api().post('/ob/budgets/prefill')).send({
      fiscalYear: YEAR + 1,
      sourceYear: YEAR,
    });
    expect(prefill.status).toBe(403);
    const createPrefilled = await limited(api().post('/ob/budgets')).send({
      name: `M7.4c nope ${faker.string.alphanumeric({ length: 6 })}`,
      fiscalYear: YEAR + 1,
      interval: 'month',
      subdivideBy: 'none',
      prefillYear: YEAR,
    });
    expect(createPrefilled.status).toBe(403);

    const copyName = `M7.4c nope ${faker.string.alphanumeric({ length: 6 })}`;
    const copy = await limited(
      api().post(`/ob/budgets/${customerBudgetId}/copy`),
    ).send({ name: copyName });
    expect(copy.status).toBe(403);
    // The rejected copy left no budget (with or without settings) behind.
    const afterCopy = await authed(api().get('/ob/budgets'));
    expect(afterCopy.status).toBe(200);
    expect(afterCopy.body.budgets.some((b: any) => b.name === copyName)).toBe(
      false,
    );
    const upstreamList = await authed(api().get('/budgets'));
    expect(upstreamList.status).toBe(200);
    expect(JSON.stringify(upstreamList.body)).not.toContain(copyName);

    const grid = await limited(
      api().get(
        `/ob/budgets/${customerBudgetId}/grid?subdivision_id=${customerId}`,
      ),
    );
    expect(grid.status).toBe(403);
    const save = await limited(
      api().put(`/ob/budgets/${customerBudgetId}/grid`),
    ).send({
      subdivision_id: customerId,
      cells: [
        { account_id: expenseAccountId, period: `${YEAR}-01-01`, amount: 5 },
      ],
    });
    expect(save.status).toBe(403);

    const overview = await limited(
      api().get(`/ob/reports/budget-overview?budgetId=${customerBudgetId}`),
    );
    expect(overview.status).toBe(403);
    const bva = await limited(
      api().get(`/ob/reports/budget-vs-actuals?budgetId=${customerBudgetId}`),
    );
    expect(bva.status).toBe(403);
  });

  it('deleting a budget removes it from the list', async () => {
    const del = await authed(api().delete(`/ob/budgets/${budgetId}`));
    expect(del.status).toBe(200);
    const list = await authed(api().get('/ob/budgets'));
    expect(list.body.budgets.some((b: any) => b.id === budgetId)).toBe(false);
  });
});
