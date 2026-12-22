// Evenbooks: the payments-received list reports the credit each payment still holds.
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const create = async (path: string, body: Record<string, unknown>) => {
  const res = await authed(api().post(path)).send(body);
  expect([res.status, path, res.body.errors]).toEqual([201, path, undefined]);
  return res.body.id as number;
};

describe('Payments received list: unapplied amount (e2e)', () => {
  it('is the amount not applied to an invoice', async () => {
    const customerId = await create('/customers', {
      displayName: `Unapplied ${faker.string.uuid()}`,
      customerType: 'business',
      currencyCode: 'USD',
    });
    const itemId = await create('/items', {
      name: faker.string.uuid(),
      type: 'service',
      sellable: true,
      purchasable: false,
      sellAccountId: 1026,
      sellPrice: 100,
    });
    const invoiceId = await create('/sale-invoices', {
      customerId,
      invoiceDate: '2026-01-10',
      dueDate: '2026-02-10',
      invoiceNo: `UN-${faker.string.uuid()}`,
      delivered: true,
      entries: [{ index: 1, itemId, quantity: 1, rate: 100 }],
    });
    const pay = (amount: number, applied: number) =>
      create('/payments-received', {
        customerId,
        paymentDate: '2026-01-11',
        amount,
        depositAccountId: 1000,
        entries: applied ? [{ invoiceId, paymentAmount: applied }] : [],
      });
    const partly = await pay(70, 40);
    const unapplied = await pay(25.5, 0);
    const closed = await pay(60, 60);

    const res = await authed(api().get('/payments-received?pageSize=1000'));
    expect(res.status).toBe(200);
    const amounts = new Map(
      res.body.data.map((p: any) => [p.id, p.unapplied_amount]),
    );
    expect(amounts.get(partly)).toBe(30);
    expect(amounts.get(unapplied)).toBe(25.5);
    expect(amounts.get(closed)).toBe(0);
  });
});
