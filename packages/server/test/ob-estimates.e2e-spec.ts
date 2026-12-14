import request = require('supertest');
import { faker } from '@faker-js/faker';
import type { Knex } from 'knex';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

// Evenbooks B2: estimate statuses, e-acceptance, conversion fix and progress invoicing.

let customerId: number;
let itemId: number;
let inventoryItemId: number;

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const createEstimate = async () => {
  const res = await authed(api().post('/sale-estimates')).send({
    customerId,
    estimateDate: '2026-01-05',
    expirationDate: '2026-02-05',
    estimateNumber: `B2-${faker.string.uuid()}`,
    delivered: true,
    entries: [
      { index: 1, itemId, quantity: 10, rate: 100, description: 'Labour' },
      { index: 2, itemId, quantity: 1, rate: 500, description: 'Materials' },
    ],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const summary = async (estimateId: number) => {
  const res = await authed(api().get(`/ob/estimates/${estimateId}/summary`));
  expect(res.status).toBe(200);
  return res.body;
};

const progressInvoice = (estimateId: number, body: Record<string, unknown>) =>
  authed(api().post(`/ob/estimates/${estimateId}/progress-invoices`)).send({
    invoiceDate: '2026-01-10',
    dueDate: '2026-02-10',
    invoiceNo: `PI-${faker.string.uuid()}`,
    ...body,
  });

describe('Evenbooks estimates (e2e)', () => {
  beforeAll(async () => {
    const customer = await authed(api().post('/customers')).send({
      displayName: `B2 Customer ${Date.now()}`,
      customerType: 'business',
      currencyCode: 'USD',
    });
    customerId = customer.body.id;
    const item = await authed(api().post('/items')).send({
      name: `B2 Service ${Date.now()}-${faker.string.alphanumeric(4)}`,
      type: 'service',
      sellable: true,
      purchasable: true,
      sellAccountId: 1026,
      costAccountId: 1019,
      sellPrice: 100,
      costPrice: 50,
    });
    itemId = item.body.id;
    const inventory = await authed(api().post('/items')).send({
      name: `B2 Stock ${Date.now()}-${faker.string.alphanumeric(4)}`,
      type: 'inventory',
      sellable: true,
      purchasable: true,
      sellAccountId: 1026,
      costAccountId: 1019,
      inventoryAccountId: 1007,
      sellPrice: 100,
      costPrice: 50,
    });
    expect(inventory.status).toBe(201);
    inventoryItemId = inventory.body.id;
  });

  it('a new estimate is pending', async () => {
    const id = await createEstimate();
    const s = await summary(id);
    expect(s.status).toBe('pending');
    expect(s.remaining_amount).toBe(1500);
  });

  it('converting with from_estimate_id marks the estimate converted and links both ways', async () => {
    const estimateId = await createEstimate();
    const invoice = await authed(api().post('/sale-invoices')).send({
      customerId,
      invoiceDate: '2026-01-10',
      dueDate: '2026-02-10',
      invoiceNo: `INV-${faker.string.uuid()}`,
      fromEstimateId: estimateId,
      delivered: true,
      entries: [{ index: 1, itemId, quantity: 15, rate: 100 }],
    });
    expect(invoice.status).toBe(201);
    const invoiceId = invoice.body.id;

    const estimate = await authed(api().get(`/sale-estimates/${estimateId}`));
    expect(estimate.body.converted_to_invoice_id).toBe(invoiceId);
    const s = await summary(estimateId);
    expect(s.status).toBe('converted');
    expect(s.is_closed).toBe(true);

    const back = await authed(
      api().get(`/ob/invoices/${invoiceId}/source-estimate`),
    );
    expect(back.body.data.estimate_id).toBe(estimateId);
    expect(back.body.data.kind).toBe('full');

    // A second conversion is rejected.
    const again = await authed(api().post('/sale-invoices')).send({
      customerId,
      invoiceDate: '2026-01-10',
      dueDate: '2026-02-10',
      invoiceNo: `INV-${faker.string.uuid()}`,
      fromEstimateId: estimateId,
      entries: [{ index: 1, itemId, quantity: 1, rate: 100 }],
    });
    expect(again.status).toBe(400);

    // A1: a posted invoice is voided, not deleted; voiding it reopens the estimate.
    await authed(api().delete(`/sale-invoices/${invoiceId}`)).expect(400);
    await authed(api().post(`/sale-invoices/${invoiceId}/void`))
      .send({ reason: 'B2 reopen' })
      .expect(200);
    expect((await summary(estimateId)).status).toBe('pending');
  });

  it('updates the status by hand with accepted by and date', async () => {
    const id = await createEstimate();
    const res = await authed(api().put(`/ob/estimates/${id}/status`)).send({
      status: 'accepted',
      acceptedBy: 'Pat Example',
      acceptedDate: '2026-01-06',
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('accepted');
    expect(res.body.accepted_by).toBe('Pat Example');

    const closed = await authed(api().put(`/ob/estimates/${id}/status`)).send({
      status: 'closed',
    });
    expect(closed.body.status).toBe('closed');
    const converted = await authed(
      api().put(`/ob/estimates/${id}/status`),
    ).send({
      status: 'converted',
    });
    expect(converted.status).toBe(400);
  });

  it('accepts an estimate through the public link once', async () => {
    const id = await createEstimate();
    const link = await authed(
      api().post(`/ob/estimates/${id}/acceptance-link`),
    ).send({});
    expect(link.status).toBe(201);
    const token = link.body.token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const view = await api().get(`/ob/public/estimates/${token}`);
    expect(view.status).toBe(200);
    expect(view.body.can_respond).toBe(true);
    expect(view.body.total).toBe(1500);

    const accepted = await api()
      .post(`/ob/public/estimates/${token}/accept`)
      .send({ name: 'Sam Customer' });
    expect(accepted.status).toBe(200);
    expect(accepted.body.status).toBe('accepted');
    expect(accepted.body.accepted_by).toBe('Sam Customer');

    const twice = await api()
      .post(`/ob/public/estimates/${token}/decline`)
      .send({ name: 'Sam Customer' });
    expect(twice.status).toBe(409);

    const s = await summary(id);
    expect(s.responded_via).toBe('link');

    await api()
      .get(`/ob/public/estimates/${'x'.repeat(43)}`)
      .expect(404);
  });

  it('declines through the link and a revoked link stops working', async () => {
    const id = await createEstimate();
    const link = await authed(
      api().post(`/ob/estimates/${id}/acceptance-link`),
    ).send({});
    const declined = await api()
      .post(`/ob/public/estimates/${link.body.token}/decline`)
      .send({ name: 'Sam Customer', reason: 'Too expensive' });
    expect(declined.body.status).toBe('rejected');
    await authed(api().delete(`/ob/estimates/${id}/acceptance-link`)).expect(
      200,
    );
    await api().get(`/ob/public/estimates/${link.body.token}`).expect(404);
  });

  it('progress invoices 40% -> lines -> remaining and closes the estimate', async () => {
    const id = await createEstimate();

    const first = await progressInvoice(id, {
      mode: 'percentage',
      percentage: 40,
    });
    expect(first.status).toBe(201);
    expect(first.body.estimate.invoiced_amount).toBe(600);

    const over = await progressInvoice(id, {
      mode: 'lines',
      lines: [{ estimateEntryIndex: 1, amount: 600.01 }],
    });
    expect(over.status).toBe(400);

    const second = await progressInvoice(id, {
      mode: 'lines',
      lines: [{ estimateEntryIndex: 1, amount: 600 }],
    });
    expect(second.status).toBe(201);
    const line1 = second.body.estimate.lines.find((l) => l.index === 1);
    expect(line1.remaining).toBe(0);

    const last = await progressInvoice(id, { mode: 'remaining' });
    expect(last.status).toBe(201);
    const s = last.body.estimate;
    expect(s.status).toBe('converted');
    expect(s.invoiced_amount).toBe(1500);
    expect(s.invoices).toHaveLength(3);

    const invoice = await authed(
      api().get(`/sale-invoices/${last.body.invoice_id}`),
    );
    expect(invoice.body.total).toBe(300);

    // Nothing left to invoice.
    expect((await progressInvoice(id, { mode: 'remaining' })).status).toBe(400);

    // Voiding a progress invoice (A1: posted invoices are voided) reopens the estimate.
    await authed(api().post(`/sale-invoices/${first.body.invoice_id}/void`))
      .send({ reason: 'B2 reopen' })
      .expect(200);
    const reopened = await summary(id);
    expect(reopened.status).toBe('pending');
    expect(reopened.remaining_amount).toBe(600);
    expect(reopened.is_partially_invoiced).toBe(true);
  });

  it('blocks deleting an estimate with progress invoices', async () => {
    const id = await createEstimate();
    await progressInvoice(id, { mode: 'percentage', percentage: 10 }).expect(
      201,
    );
    const del = await authed(api().delete(`/sale-estimates/${id}`));
    expect(del.status).toBe(400);
  });
  it('rejects an invalid accepted date', async () => {
    const id = await createEstimate();
    const res = await authed(api().put(`/ob/estimates/${id}/status`)).send({
      status: 'accepted',
      acceptedDate: '2026-02-30',
    });
    expect(res.status).toBe(400);
  });

  it('rejects a link expiry date in the past', async () => {
    const id = await createEstimate();
    const res = await authed(
      api().post(`/ob/estimates/${id}/acceptance-link`),
    ).send({ expiryDate: '2020-01-01' });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].type).toBe('ESTIMATE_LINK_INVALID_EXPIRY');
  });

  it('an expired link answers 410 for view and responses', async () => {
    const id = await createEstimate();
    const link = await authed(
      api().post(`/ob/estimates/${id}/acceptance-link`),
    ).send({});
    expect(link.status).toBe(201);
    const token = link.body.token;
    // Links can only be created 1 to 365 days ahead, so backdate this one in the system DB.
    const systemKnex = app.get<Knex>(SystemKnexConnection);
    const updated = await systemKnex('payment_links')
      .where({ linkId: token })
      .update({ expiryAt: new Date('2020-01-01T23:59:59Z') });
    expect(updated).toBe(1);
    await api().get(`/ob/public/estimates/${token}`).expect(410);
    await api()
      .post(`/ob/public/estimates/${token}/accept`)
      .send({ name: 'Sam Customer' })
      .expect(410);
    expect((await summary(id)).status).toBe('pending');
  });

  it('revoked and rotated links cannot accept or decline', async () => {
    const id = await createEstimate();
    const first = await authed(
      api().post(`/ob/estimates/${id}/acceptance-link`),
    ).send({});
    const second = await authed(
      api().post(`/ob/estimates/${id}/acceptance-link`),
    ).send({});
    // Rotating revokes the earlier token.
    await api()
      .post(`/ob/public/estimates/${first.body.token}/accept`)
      .send({ name: 'Sam Customer' })
      .expect(404);
    await authed(api().delete(`/ob/estimates/${id}/acceptance-link`)).expect(
      200,
    );
    await api()
      .post(`/ob/public/estimates/${second.body.token}/accept`)
      .send({ name: 'Sam Customer' })
      .expect(404);
    await api()
      .post(`/ob/public/estimates/${second.body.token}/decline`)
      .send({ name: 'Sam Customer' })
      .expect(404);
    expect((await summary(id)).status).toBe('pending');
  });

  it('refuses an acceptance link for a closed or converted estimate', async () => {
    const closed = await createEstimate();
    await authed(api().put(`/ob/estimates/${closed}/status`))
      .send({ status: 'closed' })
      .expect(200);
    const r1 = await authed(
      api().post(`/ob/estimates/${closed}/acceptance-link`),
    ).send({});
    expect(r1.status).toBe(400);

    const converted = await createEstimate();
    await progressInvoice(converted, { mode: 'remaining' }).expect(201);
    const r2 = await authed(
      api().post(`/ob/estimates/${converted}/acceptance-link`),
    ).send({});
    expect(r2.status).toBe(400);
  });

  it('deleting an estimate revokes its acceptance link', async () => {
    const id = await createEstimate();
    const link = await authed(
      api().post(`/ob/estimates/${id}/acceptance-link`),
    ).send({});
    await authed(api().delete(`/sale-estimates/${id}`)).expect(200);
    await api().get(`/ob/public/estimates/${link.body.token}`).expect(404);
  });

  it('rejects a partial progress amount on an inventory line', async () => {
    const res = await authed(api().post('/sale-estimates')).send({
      customerId,
      estimateDate: '2026-01-05',
      expirationDate: '2026-02-05',
      estimateNumber: `B2-${faker.string.uuid()}`,
      entries: [{ index: 1, itemId: inventoryItemId, quantity: 4, rate: 100 }],
    });
    expect(res.status).toBe(201);
    const partial = await progressInvoice(res.body.id, {
      mode: 'percentage',
      percentage: 50,
    });
    expect(partial.status).toBe(400);
    expect(partial.body.errors[0].type).toBe(
      'PROGRESS_INVOICE_INVENTORY_PARTIAL',
    );
  });

  it('a converted estimate keeps its lines but its memo can change', async () => {
    const id = await createEstimate();
    await authed(api().post('/sale-invoices'))
      .send({
        customerId,
        invoiceDate: '2026-01-10',
        dueDate: '2026-02-10',
        invoiceNo: `INV-${faker.string.uuid()}`,
        fromEstimateId: id,
        entries: [{ index: 1, itemId, quantity: 15, rate: 100 }],
      })
      .expect(201);
    const base = {
      customerId,
      estimateDate: '2026-01-05',
      expirationDate: '2026-02-05',
      estimateNumber: (await authed(api().get(`/sale-estimates/${id}`))).body
        .estimate_number,
    };
    const lines = [
      { index: 1, itemId, quantity: 10, rate: 100, description: 'Labour' },
      { index: 2, itemId, quantity: 1, rate: 500, description: 'Materials' },
    ];
    const memo = await authed(api().put(`/sale-estimates/${id}`)).send({
      ...base,
      note: 'Updated memo',
      entries: lines,
    });
    expect(memo.status).toBe(200);
    const changed = await authed(api().put(`/sale-estimates/${id}`)).send({
      ...base,
      entries: [{ ...lines[0], quantity: 20 }, lines[1]],
    });
    expect(changed.status).toBe(400);
    expect(changed.body.errors[0].type).toBe('ESTIMATE_CONVERTED_LINES_LOCKED');
  });

  it('parallel progress invoices for the same remainder cannot over-invoice', async () => {
    const id = await createEstimate();
    const results = await Promise.all(
      [1, 2, 3].map(() => progressInvoice(id, { mode: 'remaining' })),
    );
    const created = results.filter((r) => r.status === 201);
    expect(created).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(400);
    }
    const s = await summary(id);
    expect(s.invoiced_amount).toBeLessThanOrEqual(1500);
    expect(s.invoices).toHaveLength(1);
    expect(s.status).toBe('converted');
  });
});
