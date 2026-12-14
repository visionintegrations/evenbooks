import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { ChromiumlyTenancy } from '@/modules/ChromiumlyTenancy/ChromiumlyTenancy.service';

/**
 * Evenbooks B3: delayed charges/credits pulled onto invoices, and customer statements.
 * See docs/evenbooks/design/b3-delayed-charges-statements.md.
 */
const api = () => ({
  get: (url: string) =>
    request(app.getHttpServer())
      .get(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader),
  post: (url: string, body: object) =>
    request(app.getHttpServer())
      .post(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send(body),
  put: (url: string, body: object) =>
    request(app.getHttpServer())
      .put(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send(body),
  delete: (url: string) =>
    request(app.getHttpServer())
      .delete(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader),
});

const today = new Date().toISOString().slice(0, 10);
let customerId: number;
let itemId: number;

const arBalance = async () => {
  const res = await api().get(
    `/reports/customer-balance-summary?asDate=${today}&customersIds[]=${customerId}`,
  );
  const rows = res.body?.data?.customers || [];
  const row = rows.find((r: any) => r.id === customerId);
  return row ? Number(row.total.amount) : 0;
};

describe('Evenbooks B3 delayed charges and statements (e2e)', () => {
  beforeAll(async () => {
    await request(app.getHttpServer())
      .put('/transactions-locking/cancel-lock')
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send({ reason: 'Cancel lock for e2e test' });

    const customer = await api().post('/customers', {
      displayName: `B3 Customer ${Date.now()}`,
      customerType: 'business',
      currencyCode: 'USD',
    });
    customerId = customer.body.id;
    const item = await api().post('/items', {
      name: `${faker.commerce.productName()} ${Date.now()}-${faker.string.alphanumeric({ length: 4 })}`,
      type: 'service',
      sellable: true,
      purchasable: true,
      sellAccountId: 1026,
      costAccountId: 1019,
      costPrice: 10,
      sellPrice: 50,
    });
    itemId = parseInt(item.body.id, 10);
  });

  it('pulls a delayed charge and credit onto an invoice, then re-opens them on void', async () => {
    const before = await arBalance();
    const charge = await api().post('/ob/delayed-transactions', {
      type: 'charge',
      customerId,
      transactionDate: today,
      lines: [{ itemId, quantity: 2, rate: 50 }],
    });
    expect(charge.status).toBe(201);
    expect(charge.body.status).toBe('open');
    expect(charge.body.total).toBe(100);
    const credit = await api().post('/ob/delayed-transactions', {
      type: 'credit',
      customerId,
      transactionDate: today,
      lines: [{ description: 'Goodwill', itemId, quantity: 1, rate: 30 }],
    });
    expect(credit.status).toBe(201);
    // Non-posting: the customer balance has not moved.
    expect(await arBalance()).toBe(before);

    const inv = await api().post('/ob/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      entries: [{ index: 1, itemId, quantity: 1, rate: 200 }],
      delayedTransactionIds: [charge.body.id, credit.body.id],
    });
    expect(inv.status).toBe(201);
    const invoiceId = inv.body.id;
    const invoice = await api().get(`/sale-invoices/${invoiceId}`);
    expect(Number(invoice.body.total ?? invoice.body.data?.total)).toBe(270);
    expect(await arBalance()).toBe(before + 270);

    const closed = await api().get(
      `/ob/delayed-transactions/${charge.body.id}`,
    );
    expect(closed.body.status).toBe('closed');
    expect(closed.body.invoice_id).toBe(invoiceId);

    const again = await api().post('/ob/sale-invoices', {
      customerId,
      invoiceDate: today,
      delivered: true,
      entries: [{ index: 1, itemId, quantity: 1, rate: 5 }],
      delayedTransactionIds: [charge.body.id],
    });
    expect(again.status).toBe(400);
    expect(JSON.stringify(again.body)).toContain(
      'DELAYED_TRANSACTION_NOT_OPEN',
    );

    const edit = await api().put(`/ob/delayed-transactions/${charge.body.id}`, {
      type: 'charge',
      customerId,
      transactionDate: today,
      lines: [{ itemId, quantity: 1, rate: 1 }],
    });
    expect(edit.status).toBe(400);

    // A1: posted invoices are voided, not deleted.
    const voided = await api().post(`/sale-invoices/${invoiceId}/void`, {
      reason: 'B3 re-open',
    });
    expect(voided.status).toBe(200);
    const reopened = await api().get(
      `/ob/delayed-transactions?customerId=${customerId}&status=open`,
    );
    expect(reopened.body.data.map((d: any) => d.id).sort()).toEqual(
      [charge.body.id, credit.body.id].sort(),
    );
    expect(await arBalance()).toBe(before);
  });

  it('re-opens a delayed charge when its draft invoice is deleted', async () => {
    const charge = await api().post('/ob/delayed-transactions', {
      type: 'charge',
      customerId,
      transactionDate: today,
      lines: [{ itemId, quantity: 1, rate: 40 }],
    });
    expect(charge.status).toBe(201);

    const draft = await api().post('/ob/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: false,
      entries: [{ index: 1, itemId, quantity: 1, rate: 10 }],
      delayedTransactionIds: [charge.body.id],
    });
    expect(draft.status).toBe(201);
    const closed = await api().get(
      `/ob/delayed-transactions/${charge.body.id}`,
    );
    expect(closed.body.status).toBe('closed');
    expect(closed.body.invoice_id).toBe(draft.body.id);

    // A1 only blocks deleting posted documents; a draft can still be deleted.
    const deleted = await api().delete(`/sale-invoices/${draft.body.id}`);
    expect(deleted.status).toBe(200);
    const reopened = await api().get(
      `/ob/delayed-transactions/${charge.body.id}`,
    );
    expect(reopened.body.status).toBe('open');
    expect(reopened.body.invoice_id).toBeNull();
  });

  it('statement ending balance ties to the customer balance for every type', async () => {
    await api().post('/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      entries: [{ index: 1, itemId, quantity: 3, rate: 40 }],
    });
    const balance = await arBalance();
    for (const statementType of [
      'balance_forward',
      'transaction',
      'open_item',
    ]) {
      const res = await api().get(
        `/ob/customers/${customerId}/statement?statementType=${statementType}&statementDate=${today}&startDate=${today.slice(0, 8)}01&endDate=${today}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.ending_balance).toBeCloseTo(balance, 3);
      expect(res.body.reconciliation.difference).toBeCloseTo(0, 3);
      expect(res.body.aging.total).toBeCloseTo(balance, 3);
    }
    const saved = await api().post('/ob/statements', {
      statementType: 'open_item',
      statementDate: today,
      customerIds: [customerId],
    });
    expect(saved.status).toBe(201);
    expect(saved.body.statements[0].ending_balance).toBeCloseTo(balance, 3);
    const list = await api().get(`/ob/statements?customerId=${customerId}`);
    expect(list.body.statements.length).toBeGreaterThan(0);
  });

  it('renders the statement PDF through the financial-sheet template', async () => {
    const convert = jest
      .spyOn(ChromiumlyTenancy.prototype, 'convertHtmlContent')
      .mockResolvedValue(Buffer.from('%PDF-1.4'));
    try {
      const res = await api().get(
        `/ob/customers/${customerId}/statement/pdf?statementType=balance_forward&startDate=${today.slice(0, 8)}01&endDate=${today}`,
      );
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(convert).toHaveBeenCalledTimes(1);
      const html = convert.mock.calls[0][0] as string;
      expect(html).toContain('Balance forward');
      expect(html).toContain('Amount due');
      expect(html).toContain('Aging');
    } finally {
      convert.mockRestore();
    }
  });
});
