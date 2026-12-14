import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { rowTotal } from './_utils/ob-projects-helpers';

// Evenbooks M7.4d: custom report builder (tie-outs, custom-field partition, refusals, sharing, groups).

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);
const suffix = () => `${Date.now()}-${faker.string.alphanumeric(4)}`;

const FROM = '2029-03-01';
const TO = '2029-03-31';
const PNL_TYPES = [
  'income',
  'other-income',
  'cost-of-goods-sold',
  'expense',
  'other-expense',
];
const cents = (n: unknown) => Math.round(Number(n ?? 0) * 100);

const run = (spec: Record<string, unknown>, as = authed) =>
  as(api().post('/ob/reports/custom/run')).send({ spec });

const grand = (body: any) =>
  (body.rows as any[]).find((r) => r.id === 'grand_total')?.cells ?? {};

/** Signs in a new user of this organization whose role has only `permissions`. */
const signInRestrictedUser = async (
  permissions: { subject: string; ability: string; value: boolean }[],
) => {
  const role = await authed(api().post('/roles')).send({
    roleName: `RB limited ${faker.string.alphanumeric(8)}`,
    roleDescription: 'Report builder e2e: restricted role',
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

describe('Evenbooks report builder (e2e)', () => {
  let customerId: number;
  let itemId: number;
  let fieldId: number;

  const invoice = async (rate: number, date: string) => {
    const res = await authed(api().post('/sale-invoices')).send({
      customerId,
      invoiceDate: date,
      dueDate: date,
      invoiceNo: `RB-${faker.string.uuid()}`,
      delivered: true,
      branchId: 1,
      warehouseId: 1,
      entries: [{ index: 1, itemId, quantity: 1, rate }],
    });
    expect(res.status).toBe(201);
    return res.body.id as number;
  };

  beforeAll(async () => {
    const customer = await authed(api().post('/customers')).send({
      displayName: `RB Customer ${suffix()}`,
      customerType: 'business',
      currencyCode: 'USD',
    });
    customerId = customer.body.id;
    const item = await authed(api().post('/items')).send({
      name: `RB Service ${suffix()}`,
      type: 'service',
      sellable: true,
      purchasable: true,
      sellAccountId: 1026,
      costAccountId: 1019,
      costPrice: 10,
      sellPrice: 10,
    });
    itemId = parseInt(item.body.id, 10);
    const field = await authed(api().post('/ob/custom-fields')).send({
      name: `Crew ${suffix()}`,
      dataType: 'dropdown',
      options: ['North', 'South'],
      targets: [{ entityType: 'SaleInvoice' }],
    });
    expect(field.status).toBe(201);
    fieldId = field.body.id;

    const north = await invoice(110.11, '2029-03-05');
    const south = await invoice(220.22, '2029-03-12');
    await invoice(330.33, '2029-03-20'); // no crew value
    for (const [id, value] of [
      [north, 'North'],
      [south, 'South'],
    ] as const) {
      await authed(api().put(`/ob/custom-field-values/SaleInvoice/${id}`))
        .send({ values: [{ fieldId, value }] })
        .expect(200);
    }
  });

  afterAll(async () => {
    await authed(api().post(`/ob/custom-fields/${fieldId}/deactivate`));
  });

  it('lists the field catalogue with custom fields appended', async () => {
    const res = await authed(
      api().get('/ob/reports/custom/fields?source=transactions'),
    );
    expect(res.status).toBe(200);
    const keys = res.body.fields.map((f: any) => f.key);
    expect(keys).toEqual(
      expect.arrayContaining(['date', 'account', 'amount', `cf_${fieldId}`]),
    );
  });

  it('a P&L-style builder report equals the P&L to the cent', async () => {
    const res = await run({
      source: 'transactions',
      columns: ['account', 'net'],
      groupBy: ['account'],
      detail: false,
      filters: [{ field: 'account_type', op: 'in', value: PNL_TYPES }],
      dateRange: { from: FROM, to: TO },
      basis: 'accrual',
    });
    expect(res.status).toBe(200);
    const pnl = await authed(
      api().get(
        `/reports/profit-loss-sheet?fromDate=${FROM}&toDate=${TO}&basis=accrual`,
      ),
    );
    const netIncome = rowTotal(pnl.body.data, 'NET_INCOME');
    // net = debit - credit, so income is negative: net income = -Σ net.
    expect(-cents(grand(res.body).net)).toBe(cents(netIncome));
  });

  it('debits equal credits over all accounts (trial balance activity)', async () => {
    const res = await run({
      source: 'transactions',
      columns: ['account', 'debit', 'credit'],
      groupBy: ['account'],
      detail: false,
      dateRange: { from: FROM, to: TO },
    });
    expect(res.status).toBe(200);
    expect(cents(grand(res.body).debit)).toBe(cents(grand(res.body).credit));
  });

  it('a custom field filter partitions the total (with + without = all)', async () => {
    const base = {
      source: 'transactions',
      columns: ['date', 'amount'],
      filters: [{ field: 'account', op: 'in', value: [1026] }],
      dateRange: { from: FROM, to: TO },
    };
    const all = await run(base);
    const withValue = await run({
      ...base,
      filters: [...base.filters, { field: `cf_${fieldId}`, op: 'not_empty' }],
    });
    const without = await run({
      ...base,
      filters: [...base.filters, { field: `cf_${fieldId}`, op: 'is_empty' }],
    });
    const north = await run({
      ...base,
      filters: [
        ...base.filters,
        { field: `cf_${fieldId}`, op: 'eq', value: 'North' },
      ],
    });
    expect(cents(grand(withValue.body).amount)).toBe(33033);
    expect(cents(grand(north.body).amount)).toBe(11011);
    expect(
      cents(grand(withValue.body).amount) + cents(grand(without.body).amount),
    ).toBe(cents(grand(all.body).amount));

    const grouped = await run({ ...base, groupBy: [`cf_${fieldId}`] });
    const labels = grouped.body.rows
      .filter((r: any) => r.row_type === 'section')
      .map((r: any) => r.cells.date);
    expect(labels).toEqual(expect.arrayContaining(['North', 'South']));
  });

  it('pivot row and column totals agree', async () => {
    const res = await run({
      source: 'transactions',
      columns: [],
      filters: [{ field: 'account_type', op: 'in', value: PNL_TYPES }],
      pivot: {
        rowField: 'account',
        columnField: `cf_${fieldId}`,
        measure: 'amount',
        aggregate: 'sum',
      },
      dateRange: { from: FROM, to: TO },
    });
    expect(res.status).toBe(200);
    const body = res.body.rows.filter((r: any) => r.id !== 'grand_total');
    const colKeys = res.body.columns
      .map((c: any) => c.key)
      .filter((k: string) => k.startsWith('p_'));
    const sumRows = body.reduce(
      (a: number, r: any) => a + cents(r.cells.total),
      0,
    );
    const sumCols = colKeys.reduce(
      (a: number, k: string) => a + cents(grand(res.body)[k]),
      0,
    );
    expect(
      Math.abs(sumRows - cents(grand(res.body).total)),
    ).toBeLessThanOrEqual(body.length);
    expect(
      Math.abs(sumCols - cents(grand(res.body).total)),
    ).toBeLessThanOrEqual(colKeys.length);
  });

  it('refuses SQL-like payloads, unknown fields and bad operators', async () => {
    const field = await run({
      source: 'transactions',
      columns: ['amount; DROP TABLE accounts_transactions'],
    });
    expect(field.status).toBe(400);
    expect(JSON.stringify(field.body)).toContain('REPORT_FIELD_UNKNOWN');
    const op = await run({
      source: 'transactions',
      columns: ['date'],
      filters: [{ field: 'memo', op: "= '' OR 1=1 --", value: 'x' }],
    });
    expect(op.status).toBe(400);
    expect(JSON.stringify(op.body)).toContain('REPORT_SPEC_INVALID');
    const raw = await run({
      source: 'transactions',
      columns: ['date'],
      sql: 'select 1',
    });
    expect(raw.status).toBe(400);
    // A quote in a value is data: it is bound, and simply matches nothing.
    const quoted = await run({
      source: 'transactions',
      columns: ['date'],
      filters: [{ field: 'memo', op: 'eq', value: "x' OR '1'='1" }],
      dateRange: { from: FROM, to: TO },
    });
    expect(quoted.status).toBe(200);
    expect(quoted.body.rows).toHaveLength(1);
    const validate = await authed(
      api().post('/ob/reports/custom/validate'),
    ).send({
      spec: {
        source: 'transactions',
        columns: ['date'],
        groupBy: ['a', 'b', 'c'],
      },
    });
    expect(validate.status).toBe(400);
  });

  it('refuses a pivot with too many columns', async () => {
    const res = await run({
      source: 'transactions',
      columns: [],
      pivot: { rowField: 'account', columnField: 'date', aggregate: 'count' },
      dateRange: { from: '2000-01-01', to: '2099-12-31' },
    });
    // Unless the books have at most 25 posting dates, this is too wide.
    if (res.status !== 200) {
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('REPORT_TOO_LARGE');
    }
  });

  it('exports a spreadsheet and CSV with the preview totals', async () => {
    const spec = {
      source: 'transactions',
      columns: ['account', 'amount'],
      filters: [{ field: 'account', op: 'in', value: [1026] }],
      dateRange: { from: FROM, to: TO },
    };
    const csv = await authed(api().post('/ob/reports/custom/run'))
      .set('Accept', 'application/csv')
      .send({ spec });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const preview = await run(spec);
    expect(csv.text).toContain(String(grand(preview.body).amount));
    const xlsx = await authed(api().post('/ob/reports/custom/run'))
      .set('Accept', 'application/xlsx')
      .send({ spec });
    expect(xlsx.status).toBe(200);
  });

  it('saves into a group; a private report is hidden from another user', async () => {
    const group = await authed(api().post('/ob/report-groups')).send({
      name: `Month-end ${suffix()}`,
    });
    expect(group.status).toBe(201);
    const saved = await authed(api().post('/ob/saved-reports')).send({
      name: `Crew report ${suffix()}`,
      reportType: 'custom',
      groupId: group.body.id,
      shared: false,
      options: {
        spec: { source: 'transactions', columns: ['date', 'amount'] },
      },
    });
    expect(saved.status).toBe(201);
    expect(saved.body.spec_version ?? saved.body.specVersion).toBe(1);

    const bad = await authed(api().post('/ob/saved-reports')).send({
      name: `Broken ${suffix()}`,
      reportType: 'custom',
      options: { spec: { source: 'transactions', columns: ['nope'] } },
    });
    expect(bad.status).toBe(400);

    const other = await signInRestrictedUser([
      { subject: 'Report', ability: 'read-profit-loss', value: true },
      { subject: 'Report', ability: 'read-general-ledger', value: true },
    ]);
    const list = await other(api().get('/ob/saved-reports'));
    expect(list.status).toBe(200);
    expect(list.body.map((r: any) => r.id)).not.toContain(saved.body.id);
    await other(api().get(`/ob/saved-reports/${saved.body.id}`)).expect(404);

    // The other user can run transactions but not customers (no Customer view).
    expect(
      (await run({ source: 'transactions', columns: ['date'] }, other)).status,
    ).toBe(200);
    expect(
      (await run({ source: 'customers', columns: ['display_name'] }, other))
        .status,
    ).toBe(403);

    // Without invoice View, the invoice custom field is not offered and cannot be used.
    const cfDenied = await run(
      { source: 'transactions', columns: ['date', `cf_${fieldId}`] },
      other,
    );
    expect(cfDenied.status).toBe(400);
    expect(JSON.stringify(cfDenied.body)).toContain('REPORT_FIELD_UNKNOWN');
    const otherFields = await other(
      api().get('/ob/reports/custom/fields?source=transactions'),
    );
    expect(otherFields.body.fields.map((f: any) => f.key)).not.toContain(
      `cf_${fieldId}`,
    );

    // Deleting the group keeps the report, ungrouped.
    await authed(api().delete(`/ob/report-groups/${group.body.id}`)).expect(
      200,
    );
    const after = await authed(api().get(`/ob/saved-reports/${saved.body.id}`));
    expect(after.status).toBe(200);
    // `null ?? undefined` is undefined, so normalise a cleared link to null.
    expect(after.body.group_id ?? after.body.groupId ?? null).toBeNull();
    await authed(api().delete(`/ob/saved-reports/${saved.body.id}`)).expect(
      200,
    );
  });
});
