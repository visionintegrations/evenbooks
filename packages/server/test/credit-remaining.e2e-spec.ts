import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createVendor,
  fetchLegs,
  getBaseCurrency,
} from './_utils/gl';

// Evenbooks P4a (D9): the remaining credit of a credit memo or vendor credit is
// its posted total (after discount and adjustment), not the line subtotal, so
// it can never be applied or refunded beyond what it took off A/R or A/P
// (design/p4-credits-paid-at-sale.md).
describe('Remaining credit is the posted total (e2e)', () => {
  let customerId: number;
  let vendorId: number;
  let itemId: number;

  const body = (res: request.Response) => res.body.data ?? res.body;
  const errorType = (res: request.Response) => res.body.errors?.[0]?.type;

  beforeAll(async () => {
    await cancelTransactionsLock();
    const currency = await getBaseCurrency();
    customerId = await createCustomer(currency);
    vendorId = await createVendor(currency);
    itemId = await createServiceItem();
  });

  const entries = (rate: number) => [{ index: 1, itemId, quantity: 1, rate }];

  const contactLegNet = async (type: string, id: number, contactId: number) => {
    const legs = await fetchLegs(type, id, 'accrual');
    return legs
      .filter((leg) => leg.contactId === contactId)
      .reduce((sum, leg) => sum + leg.debit.amount - leg.credit.amount, 0);
  };

  describe('Credit memo', () => {
    let creditNoteId: number;
    let invoiceId: number;

    const remaining = async () =>
      Number(
        body(
          await request(app.getHttpServer())
            .get(`/credit-notes/${creditNoteId}`)
            .set(authHeaders())
            .expect(200),
        ).credits_remaining,
      );

    beforeAll(async () => {
      const cn = await request(app.getHttpServer())
        .post('/credit-notes')
        .set(authHeaders())
        .send({
          customerId,
          creditNoteDate: '2022-03-01',
          creditNoteNumber: faker.string.uuid(),
          open: true,
          discount: 100,
          discountType: 'amount',
          branchId: 1,
          warehouseId: 1,
          entries: entries(1000),
        })
        .expect(201);
      creditNoteId = cn.body.id;

      const inv = await request(app.getHttpServer())
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId,
          invoiceDate: '2022-03-01',
          dueDate: '2022-04-01',
          invoiceNo: faker.string.uuid(),
          delivered: true,
          branchId: 1,
          warehouseId: 1,
          entries: entries(2000),
        })
        .expect(201);
      invoiceId = inv.body.id;
    });

    it('remaining credit equals the A/R row posted (900, not 1000)', async () => {
      const arNet = await contactLegNet('CreditNote', creditNoteId, customerId);
      expect(arNet).toBeCloseTo(-900, 2);
      expect(await remaining()).toBeCloseTo(900, 2);
    });

    it('refuses a refund of 900.01 and changes nothing', async () => {
      const res = await request(app.getHttpServer())
        .post(`/credit-notes/${creditNoteId}/refunds`)
        .set(authHeaders())
        .send({
          fromAccountId: 1000,
          amount: 900.01,
          exchangeRate: 1,
          referenceNo: faker.string.uuid(),
          date: '2022-03-02',
        })
        .expect(400);
      expect(errorType(res)).toBe('CREDIT_NOTE_HAS_NO_REMAINING_AMOUNT');
      expect(await remaining()).toBeCloseTo(900, 2);
    });

    it('refuses applying 900.01 to an invoice and changes nothing', async () => {
      const res = await request(app.getHttpServer())
        .post(`/credit-notes/${creditNoteId}/apply-invoices`)
        .set(authHeaders())
        .send({ entries: [{ invoiceId, amount: 900.01 }] })
        .expect(400);
      expect(errorType(res)).toBe('CREDIT_NOTE_HAS_NO_REMAINING_AMOUNT');
      expect(await remaining()).toBeCloseTo(900, 2);
    });

    it('applies exactly 900, leaving 0 remaining', async () => {
      await request(app.getHttpServer())
        .post(`/credit-notes/${creditNoteId}/apply-invoices`)
        .set(authHeaders())
        .send({ entries: [{ invoiceId, amount: 900 }] })
        .expect(201);
      expect(await remaining()).toBeCloseTo(0, 2);
    });
  });

  describe('Vendor credit', () => {
    let vendorCreditId: number;

    const remaining = async () =>
      Number(
        body(
          await request(app.getHttpServer())
            .get(`/vendor-credits/${vendorCreditId}`)
            .set(authHeaders())
            .expect(200),
        ).credits_remaining,
      );

    beforeAll(async () => {
      const vc = await request(app.getHttpServer())
        .post('/vendor-credits')
        .set(authHeaders())
        .send({
          vendorId,
          exchangeRate: 1,
          vendorCreditNumber: faker.string.uuid(),
          vendorCreditDate: '2022-03-01',
          open: true,
          discount: 100,
          discountType: 'amount',
          branchId: 1,
          warehouseId: 1,
          entries: entries(1000),
        })
        .expect(201);
      vendorCreditId = vc.body.id;
    });

    it('remaining credit equals the A/P row posted (900, not 1000)', async () => {
      const apNet = await contactLegNet(
        'VendorCredit',
        vendorCreditId,
        vendorId,
      );
      expect(apNet).toBeCloseTo(900, 2);
      expect(await remaining()).toBeCloseTo(900, 2);
    });

    const refund = (amount: number) =>
      request(app.getHttpServer())
        .post(`/vendor-credits/${vendorCreditId}/refund`)
        .set(authHeaders())
        .send({
          depositAccountId: 1000,
          amount,
          exchangeRate: 1,
          referenceNo: faker.string.uuid(),
          date: '2022-03-02',
        });

    it('refuses a refund of 900.01 and changes nothing', async () => {
      const res = await refund(900.01).expect(400);
      expect(errorType(res)).toBe('VENDOR_CREDIT_HAS_NO_CREDITS_REMAINING');
      expect(await remaining()).toBeCloseTo(900, 2);
    });

    it('refunds exactly 900, leaving 0 remaining', async () => {
      await refund(900).expect(201);
      expect(await remaining()).toBeCloseTo(0, 2);
    });
  });
});
