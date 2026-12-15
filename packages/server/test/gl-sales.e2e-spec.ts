import request = require('supertest');
import { faker } from '@faker-js/faker';
import * as moment from 'moment';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createTaxRate,
  enableMultiCurrency,
  expectBalanced,
  expectLegs,
  fetchLegs,
  getBaseCurrency,
} from './_utils/gl';

describe('GL entries — Sales transactions (e2e)', () => {
  let baseCurrency: string;
  let customerId: number;
  let foreignCustomerId: number;
  let itemId: number;
  let taxRate10: number;

  beforeAll(async () => {
    await cancelTransactionsLock();

    baseCurrency = await getBaseCurrency();
    customerId = await createCustomer(baseCurrency);
    await enableMultiCurrency();
    foreignCustomerId = await createCustomer('EUR');
    itemId = await createServiceItem();
    taxRate10 = await createTaxRate(10);
  });

  describe('Sale Invoice', () => {
    const createInvoice = async (overrides: Record<string, any> = {}) => {
      const res = await request(app.getHttpServer())
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId,
          invoiceDate: '2023-01-01',
          dueDate: '2023-02-01',
          invoiceNo: faker.string.uuid(),
          referenceNo: 'REF-000201',
          delivered: true,
          discountType: 'percentage',
          discount: 10,
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 1,
              rate: 1000,
              description: 'Item description...',
            },
          ],
          ...overrides,
        })
        .expect(201);

      return res.body.id;
    };

    it('posts a balanced journal for a plain delivered invoice with discount', async () => {
      const invoiceId = await createInvoice();

      const legs = await fetchLegs('SaleInvoice', invoiceId);

      expectBalanced(legs);
      // The invoice journal entries are accrual basis flagged.
      expect(legs.every((leg) => leg.basis === 'accrual')).toBe(true);
      expectLegs(
        legs,
        [
          { accountCode: '10007', contactId: customerId, debit: 900 },
          { accountCode: '50002', credit: 1000 },
          { accountCode: '40008', debit: 100 },
        ],
        'SaleInvoice',
      );
    });

    it('posts a balanced journal for a tax-exclusive invoice', async () => {
      const invoiceId = await createInvoice({
        entries: [
          {
            index: 1,
            itemId,
            quantity: 1,
            rate: 1000,
            taxRateId: taxRate10,
            description: 'Item description...',
          },
        ],
      });

      const legs = await fetchLegs('SaleInvoice', invoiceId);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10007', contactId: customerId, debit: 1000 },
          { accountCode: '50002', credit: 1000 },
          { accountCode: '20006', credit: 100 },
          { accountCode: '40008', debit: 100 },
        ],
        'SaleInvoice',
      );
    });

    it('posts a balanced journal for a tax-inclusive invoice', async () => {
      const invoiceId = await createInvoice({
        isInclusiveTax: true,
        entries: [
          {
            index: 1,
            itemId,
            quantity: 1,
            rate: 1000,
            taxRateId: taxRate10,
            description: 'Item description...',
          },
        ],
      });

      const legs = await fetchLegs('SaleInvoice', invoiceId);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10007', contactId: customerId, debit: 900 },
          { accountCode: '50002', credit: 909.09 },
          { accountCode: '20006', credit: 90.91 },
          { accountCode: '40008', debit: 100 },
        ],
        'SaleInvoice',
      );
    });

    it('posts a balanced journal for an invoice with adjustment', async () => {
      const invoiceId = await createInvoice({
        adjustment: 50,
      });

      const legs = await fetchLegs('SaleInvoice', invoiceId);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10007', contactId: customerId, debit: 950 },
          { accountCode: '50002', credit: 1000 },
          { accountCode: '40008', debit: 100 },
          { accountCode: '40010', credit: 50 },
        ],
        'SaleInvoice',
      );
    });

    it('posts a balanced journal for a multi-currency tax-exclusive invoice', async () => {
      const invoiceId = await createInvoice({
        customerId: foreignCustomerId,
        exchangeRate: 1.2,
        entries: [
          {
            index: 1,
            itemId,
            quantity: 1,
            rate: 1000,
            taxRateId: taxRate10,
            description: 'Item description...',
          },
        ],
      });

      const legs = await fetchLegs('SaleInvoice', invoiceId);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { contactId: foreignCustomerId, debit: 1200 },
          { accountCode: '50002', credit: 1200 },
          { accountCode: '20006', credit: 120 },
          { accountCode: '40008', debit: 120 },
        ],
        'SaleInvoice',
      );
    });
  });

  describe('Sale Receipt', () => {
    it('posts a balanced journal for a closed sale receipt with discount', async () => {
      const res = await request(app.getHttpServer())
        .post('/sale-receipts')
        .set(authHeaders())
        .send({
          customerId,
          depositAccountId: 1000,
          receiptDate: '2022-02-02',
          receiptNumber: faker.string.uuid(),
          referenceNo: '123',
          closed: true,
          discount: 100,
          discountType: 'amount',
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 1,
              rate: 2000,
              description: 'asdfsadf',
            },
          ],
        })
        .expect(201);

      const legs = await fetchLegs('SaleReceipt', res.body.id);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10001', debit: 1900 },
          { accountCode: '50002', credit: 2000 },
          { accountCode: '40008', debit: 100 },
        ],
        'SaleReceipt',
      );
    });

    it('posts a balanced journal for a closed sale receipt with an amount-type line discount', async () => {
      const res = await request(app.getHttpServer())
        .post('/sale-receipts')
        .set(authHeaders())
        .send({
          customerId,
          depositAccountId: 1000,
          receiptDate: '2022-02-02',
          receiptNumber: faker.string.uuid(),
          referenceNo: '123',
          closed: true,
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 2,
              rate: 1000,
              discount: 100,
              discountType: 'amount',
              description: 'Item description...',
            },
          ],
        })
        .expect(201);

      const legs = await fetchLegs('SaleReceipt', res.body.id);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          { accountCode: '10001', debit: 1900 },
          { accountCode: '50002', credit: 1900 },
        ],
        'SaleReceipt',
      );
    });
  });

  describe('Payment Received', () => {
    it('posts a balanced journal for a payment received against an invoice', async () => {
      const invoiceRes = await request(app.getHttpServer())
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId,
          invoiceDate: '2023-01-01',
          dueDate: '2023-02-01',
          invoiceNo: faker.string.uuid(),
          referenceNo: 'REF-000201',
          delivered: true,
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 1,
              rate: 1000,
              description: 'Item description...',
            },
          ],
        })
        .expect(201);

      const paymentRes = await request(app.getHttpServer())
        .post('/payments-received')
        .set(authHeaders())
        .send({
          customerId,
          paymentDate: '2023-01-01',
          exchangeRate: 1,
          referenceNo: faker.string.uuid(),
          depositAccountId: 1000,
          paymentReceiveNo: faker.string.uuid(),
          statement: 'Payment received for invoice',
          entries: [
            { index: 1, invoiceId: invoiceRes.body.id, paymentAmount: 1000 },
          ],
          branchId: 1,
        })
        .expect(201);

      const accrualLegs = await fetchLegs(
        'PaymentReceive',
        paymentRes.body.id,
        'accrual',
      );
      const cashLegs = await fetchLegs(
        'PaymentReceive',
        paymentRes.body.id,
        'cash',
      );

      expectBalanced(accrualLegs);
      expectLegs(
        accrualLegs,
        [
          // Accrual basis: Dr deposit / Cr A/R.
          { accountCode: '10001', debit: 1000, basis: 'accrual' },
          {
            accountCode: '10007',
            contactId: customerId,
            credit: 1000,
            basis: 'accrual',
          },
        ],
        'PaymentReceive (accrual)',
      );

      expectBalanced(cashLegs);
      expectLegs(
        cashLegs,
        [
          // Cash basis: Dr deposit / Cr income.
          { accountCode: '10001', debit: 1000, basis: 'cash' },
          { accountCode: '50002', credit: 1000, basis: 'cash' },
        ],
        'PaymentReceive (cash)',
      );
    });

    it('posts both accrual and cash journals for a partial payment of a taxed invoice', async () => {
      const invoiceRes = await request(app.getHttpServer())
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId,
          invoiceDate: '2023-01-01',
          dueDate: '2023-02-01',
          invoiceNo: faker.string.uuid(),
          referenceNo: 'REF-000202',
          delivered: true,
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 1,
              rate: 1000,
              taxRateId: taxRate10,
              description: 'Item description...',
            },
          ],
        })
        .expect(201);

      const paymentRes = await request(app.getHttpServer())
        .post('/payments-received')
        .set(authHeaders())
        .send({
          customerId,
          paymentDate: '2023-01-01',
          exchangeRate: 1,
          referenceNo: faker.string.uuid(),
          depositAccountId: 1000,
          paymentReceiveNo: faker.string.uuid(),
          statement: 'Partial payment received for invoice',
          entries: [
            { index: 1, invoiceId: invoiceRes.body.id, paymentAmount: 550 },
          ],
          branchId: 1,
        })
        .expect(201);

      const accrualLegs = await fetchLegs(
        'PaymentReceive',
        paymentRes.body.id,
        'accrual',
      );
      const cashLegs = await fetchLegs(
        'PaymentReceive',
        paymentRes.body.id,
        'cash',
      );

      expectBalanced(accrualLegs);
      expectLegs(
        accrualLegs,
        [
          // Accrual basis: Dr deposit / Cr A/R.
          { accountCode: '10001', debit: 550, basis: 'accrual' },
          {
            accountCode: '10007',
            contactId: customerId,
            credit: 550,
            basis: 'accrual',
          },
        ],
        'PaymentReceive (accrual)',
      );

      expectBalanced(cashLegs);
      expectLegs(
        cashLegs,
        [
          // Cash basis: the paid proportion of the invoice composition.
          { accountCode: '10001', debit: 550, basis: 'cash' },
          { accountCode: '50002', credit: 500, basis: 'cash' },
          { accountCode: '20006', credit: 50, basis: 'cash' },
        ],
        'PaymentReceive (cash)',
      );
    });
  });

  describe('Credit Note', () => {
    it('posts a balanced journal for an opened credit note with discount', async () => {
      const res = await request(app.getHttpServer())
        .post('/credit-notes')
        .set(authHeaders())
        .send({
          customerId,
          creditNoteDate: '2020-02-02',
          open: true,
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 1,
              rate: 1000,
              description: "It's description here.",
            },
          ],
          discount: '100',
          discountType: 'amount',
        })
        .expect(201);

      const legs = await fetchLegs('CreditNote', res.body.id);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          {
            accountCode: '10007',
            contactId: customerId,
            credit: 900,
            basis: 'accrual',
          },
          { accountCode: '50002', debit: 1000, basis: 'accrual' },
          { accountCode: '40008', credit: 100, basis: 'accrual' },
        ],
        'CreditNote',
      );
    });

    it('posts a balanced journal for an opened credit note with an amount-type line discount', async () => {
      const res = await request(app.getHttpServer())
        .post('/credit-notes')
        .set(authHeaders())
        .send({
          customerId,
          creditNoteDate: '2020-02-02',
          open: true,
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 2,
              rate: 1000,
              discount: 100,
              discountType: 'amount',
              description: "It's description here.",
            },
          ],
        })
        .expect(201);

      const legs = await fetchLegs('CreditNote', res.body.id);

      expectBalanced(legs);
      expectLegs(
        legs,
        [
          {
            accountCode: '10007',
            contactId: customerId,
            credit: 1900,
            basis: 'accrual',
          },
          { accountCode: '50002', debit: 1900, basis: 'accrual' },
        ],
        'CreditNote',
      );
    });

    it('posts both accrual and cash journals for a credit note refund', async () => {
      const creditNoteRes = await request(app.getHttpServer())
        .post('/credit-notes')
        .set(authHeaders())
        .send({
          customerId,
          creditNoteDate: '2020-02-02',
          open: true,
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 1,
              rate: 1000,
              description: "It's description here.",
            },
          ],
        })
        .expect(201);

      const refundRes = await request(app.getHttpServer())
        .post(`/credit-notes/${creditNoteRes.body.id}/refunds`)
        .set(authHeaders())
        .send({
          fromAccountId: 1000,
          amount: 1000,
          exchangeRate: 1,
          referenceNo: faker.string.uuid(),
          description: 'Refund credit note',
          date: '2020-02-03',
        })
        .expect(201);

      const accrualLegs = await fetchLegs(
        'RefundCreditNote',
        refundRes.body.id,
        'accrual',
      );
      const cashLegs = await fetchLegs(
        'RefundCreditNote',
        refundRes.body.id,
        'cash',
      );

      expectBalanced(accrualLegs);
      expectLegs(
        accrualLegs,
        [
          // Accrual basis: Dr A/R / Cr withdrawal account.
          {
            accountCode: '10007',
            contactId: customerId,
            debit: 1000,
            basis: 'accrual',
          },
          { accountCode: '10001', credit: 1000, basis: 'accrual' },
        ],
        'RefundCreditNote (accrual)',
      );

      expectBalanced(cashLegs);
      expectLegs(
        cashLegs,
        [
          // Cash basis: Dr income / Cr withdrawal account.
          { accountCode: '50002', debit: 1000, basis: 'cash' },
          { accountCode: '10001', credit: 1000, basis: 'cash' },
        ],
        'RefundCreditNote (cash)',
      );
    });
  });

  describe('Sale Invoice Write-off', () => {
    it('posts a balanced journal for an invoice write-off', async () => {
      const invoiceRes = await request(app.getHttpServer())
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId,
          invoiceDate: '2023-01-01',
          dueDate: '2023-02-01',
          invoiceNo: faker.string.uuid(),
          referenceNo: 'REF-000201',
          delivered: true,
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              itemId,
              quantity: 1,
              rate: 1000,
              description: 'Item description...',
            },
          ],
        })
        .expect(201);

      await request(app.getHttpServer())
        .post(`/sale-invoices/${invoiceRes.body.id}/writeoff`)
        .set(authHeaders())
        .send({
          expenseAccountId: 1024,
          date: '2023-01-15',
          reason: 'Write off reason',
        })
        .expect(200);

      const legs = await fetchLegs('InvoiceWriteOff', invoiceRes.body.id);

      expectBalanced(legs);
      // The write-off entries are dated on the write-off date, not the invoice date.
      expect(
        legs.every(
          (leg) => moment(leg.date).format('YYYY-MM-DD') === '2023-01-15',
        ),
      ).toBe(true);
      expectLegs(
        legs,
        [
          { accountCode: '40007', debit: 1000, basis: 'accrual' },
          {
            accountCode: '10007',
            contactId: customerId,
            credit: 1000,
            basis: 'accrual',
          },
        ],
        'InvoiceWriteOff',
      );

      // The write-off has no cash movement, so it must not appear in the
      // cash basis journal.
      const cashLegs = await fetchLegs(
        'InvoiceWriteOff',
        invoiceRes.body.id,
        'cash',
      );
      expect(cashLegs).toHaveLength(0);
    });

    // Evenbooks P9b follow-up: a foreign write-off posts the exact home amount
    // and the audit log records the same one. 200 EUR @1.234449995, 100 paid
    // at the same rate, the other 100 written off: 100 x 1.234449995 =
    // 123.4449995 -> 123.44 (a float product read to 6 decimals first gave
    // 123.45). Dated 2032; assertions stay on this invoice's own rows.
    it('posts the exact home amount for a foreign write-off at a 9-decimal rate', async () => {
      const rate = 1.234449995;
      const invoiceRes = await request(app.getHttpServer())
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId: foreignCustomerId,
          invoiceDate: '2032-03-10',
          dueDate: '2032-03-10',
          invoiceNo: faker.string.uuid(),
          delivered: true,
          exchangeRate: rate,
          branchId: 1,
          warehouseId: 1,
          entries: [{ index: 1, itemId, quantity: 1, rate: 200 }],
        })
        .expect(201);
      const invoiceId = invoiceRes.body.id;

      const paymentRes = await request(app.getHttpServer())
        .post('/payments-received')
        .set(authHeaders())
        .send({
          customerId: foreignCustomerId,
          paymentDate: '2032-03-12',
          exchangeRate: rate,
          depositAccountId: 1000,
          paymentReceiveNo: faker.string.uuid(),
          entries: [{ index: 1, invoiceId, paymentAmount: 100 }],
          branchId: 1,
        })
        .expect(201);

      const reason = `P9b exact ${faker.string.alphanumeric(6)}`;
      await request(app.getHttpServer())
        .post(`/sale-invoices/${invoiceId}/writeoff`)
        .set(authHeaders())
        .send({ expenseAccountId: 1024, date: '2032-03-20', reason })
        .expect(200);

      const legs = await fetchLegs('InvoiceWriteOff', invoiceId);
      expectBalanced(legs);
      expect(legs).toHaveLength(2);
      expect(legs.map((l) => l.debit.amount + l.credit.amount)).toEqual([
        123.44, 123.44,
      ]);

      const logs = await request(app.getHttpServer())
        .get('/audit-logs')
        .set(authHeaders())
        .query({ subject: 'SaleInvoice', page: 1, page_size: 100 })
        .expect(200);
      const row = (logs.body.data ?? []).find(
        (r: any) => r.subject_id === invoiceId && r.metadata?.reason === reason,
      );
      const amountLocal =
        row?.metadata?.amount_local ?? row?.metadata?.amountLocal;
      expect(amountLocal).toBe(123.44);

      // The invoice, the payment (re-posted as final) and the write-off clear
      // this invoice's A/R to within one cent in home currency. Known gap
      // (docs/evenbooks/KNOWN_ISSUES.md, P9b): the invoice's own A/R line is
      // still a float product, while the payment and the write-off settle
      // against homeCents(total, rate), so the three can differ by a cent.
      const arCredit = legs.find((l) => l.contactId === foreignCustomerId);
      expect(arCredit).toBeDefined();
      const arLegs = [
        ...(await fetchLegs('SaleInvoice', invoiceId)),
        ...(await fetchLegs('PaymentReceive', paymentRes.body.id)),
        ...legs,
      ].filter((l) => l.accountId === arCredit?.accountId);
      const net = arLegs.reduce(
        (s, l) =>
          s +
          Math.round(l.debit.amount * 100) -
          Math.round(l.credit.amount * 100),
        0,
      );
      expect(Math.abs(net)).toBeLessThanOrEqual(1);
    });
  });
});
