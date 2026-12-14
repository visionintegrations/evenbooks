import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createTaxRate,
  expectBalanced,
  expectLegs,
  fetchLegs,
  getBaseCurrency,
} from './_utils/gl';

// Evenbooks P4a (D1): sales receipts and credit memos post sales tax the way
// invoices do (design/p4-credits-paid-at-sale.md). Account codes are the
// seeded chart: 10001 bank, 10007 A/R, 50002 sales, 20006 sales tax payable.
describe('Sales tax on sales receipts and credit memos (e2e)', () => {
  let customerId: number;
  let itemId: number;
  let taxRate10: number;

  const body = (res: request.Response) => res.body.data ?? res.body;

  beforeAll(async () => {
    await cancelTransactionsLock();
    customerId = await createCustomer(await getBaseCurrency());
    itemId = await createServiceItem();
    taxRate10 = await createTaxRate(10);
  });

  const line = (rate: number, taxed = true) => ({
    index: 1,
    itemId,
    quantity: 1,
    rate,
    ...(taxed ? { taxRateId: taxRate10 } : {}),
  });

  const createReceipt = async (overrides: Record<string, any> = {}) => {
    const res = await request(app.getHttpServer())
      .post('/sale-receipts')
      .set(authHeaders())
      .send({
        customerId,
        depositAccountId: 1000,
        receiptDate: '2022-02-02',
        receiptNumber: faker.string.uuid(),
        closed: true,
        branchId: 1,
        warehouseId: 1,
        entries: [line(1000)],
        ...overrides,
      })
      .expect(201);
    return res.body.id as number;
  };

  const createCreditNote = async (overrides: Record<string, any> = {}) => {
    const res = await request(app.getHttpServer())
      .post('/credit-notes')
      .set(authHeaders())
      .send({
        customerId,
        creditNoteDate: '2022-02-02',
        creditNoteNumber: faker.string.uuid(),
        open: true,
        branchId: 1,
        warehouseId: 1,
        entries: [line(1000)],
        ...overrides,
      })
      .expect(201);
    return res.body.id as number;
  };

  describe('Sale receipt', () => {
    it('posts Cr Sales Tax Payable for a tax-exclusive receipt and totals with tax', async () => {
      const id = await createReceipt();
      const legs = await fetchLegs('SaleReceipt', id);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10001', debit: 1100 },
          { accountCode: '50002', credit: 1000 },
          { accountCode: '20006', credit: 100 },
        ],
        'SaleReceipt',
      );

      const res = await request(app.getHttpServer())
        .get(`/sale-receipts/${id}`)
        .set(authHeaders())
        .expect(200);
      expect(Number(body(res).tax_amount_withheld)).toBeCloseTo(100, 2);
      expect(Number(body(res).total)).toBeCloseTo(1100, 2);
    });

    it('splits the tax out of a tax-inclusive receipt', async () => {
      const id = await createReceipt({ isInclusiveTax: true });
      const legs = await fetchLegs('SaleReceipt', id);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10001', debit: 1000 },
          { accountCode: '50002', credit: 909.09 },
          { accountCode: '20006', credit: 90.91 },
        ],
        'SaleReceipt',
      );
    });

    it('keeps an untaxed receipt exactly as before', async () => {
      const id = await createReceipt({ entries: [line(1000, false)] });
      const legs = await fetchLegs('SaleReceipt', id);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10001', debit: 1000 },
          { accountCode: '50002', credit: 1000 },
        ],
        'SaleReceipt',
      );
    });

    it('balances an odd-cent, multi-line, tax-inclusive receipt', async () => {
      const id = await createReceipt({
        isInclusiveTax: true,
        entries: [1, 2, 3].map((index) => ({ ...line(3.33), index })),
      });
      expectBalanced(await fetchLegs('SaleReceipt', id));
    });
  });

  describe('Credit memo', () => {
    it('posts Dr Sales Tax Payable and credits A/R with the tax', async () => {
      const id = await createCreditNote();
      const legs = await fetchLegs('CreditNote', id);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10007', contactId: customerId, credit: 1100 },
          { accountCode: '50002', debit: 1000 },
          { accountCode: '20006', debit: 100 },
        ],
        'CreditNote',
      );

      const res = await request(app.getHttpServer())
        .get(`/credit-notes/${id}`)
        .set(authHeaders())
        .expect(200);
      expect(Number(body(res).credits_remaining)).toBeCloseTo(1100, 2);
    });

    it('allows a full refund of a taxed credit memo, tax included', async () => {
      const id = await createCreditNote();

      const refund = await request(app.getHttpServer())
        .post(`/credit-notes/${id}/refunds`)
        .set(authHeaders())
        .send({
          fromAccountId: 1000,
          amount: 1100,
          exchangeRate: 1,
          referenceNo: faker.string.uuid(),
          date: '2022-02-03',
        })
        .expect(201);

      expectBalanced(
        await fetchLegs('RefundCreditNote', refund.body.id, 'accrual'),
      );
      // Cash basis: the refund also reverses the tax share (here all of it).
      const cashLegs = await fetchLegs(
        'RefundCreditNote',
        refund.body.id,
        'cash',
      );
      expectBalanced(cashLegs);
      expectLegs(
        cashLegs,
        [
          { accountCode: '10001', credit: 1100 },
          { accountCode: '50002', debit: 1000 },
          { accountCode: '20006', debit: 100 },
        ],
        'RefundCreditNote cash',
      );

      const res = await request(app.getHttpServer())
        .get(`/credit-notes/${id}`)
        .set(authHeaders())
        .expect(200);
      expect(Number(body(res).credits_remaining)).toBeCloseTo(0, 2);
    });
  });
});
