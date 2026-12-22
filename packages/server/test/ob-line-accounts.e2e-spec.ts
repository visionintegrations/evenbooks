import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createTaxRate,
  createVendor,
  enableMultiCurrency,
  expectBalanced,
  expectLegs,
  fetchLegs,
  getBaseCurrency,
  legAmount,
} from './_utils/gl';
import {
  AccountsByCode,
  collectAccountNodes,
  fetchAccountsByCode,
  fetchBalanceSheet,
  findNodeTotal,
} from './_utils/balance-sheet';

const AR = '10007';
const AP = '20001';
const LOAN = '20003';
const EQUIPMENT = '10005';
const TAX_PAYABLE = '20006';
const INCOME = '50002';
const EXPENSE = '40002';

/**
 * Evenbooks: expense, bill and invoice lines on loan, asset and tax accounts.
 *
 * The report fixtures use their own far-future dates, and the assertions compare
 * with a baseline, so other specs on the shared tenant don't disturb them.
 */
describe('Lines on loan, asset and tax accounts (e2e)', () => {
  let accounts: AccountsByCode;
  let customerId: number;
  let vendorId: number;

  const id = (code: string) => accounts[code].id;

  const post = (path: string, body: object) =>
    request(app.getHttpServer()).post(path).set(authHeaders()).send(body);

  const errorTypes = (res: request.Response) =>
    (res.body.errors ?? []).map((error: { type: string }) => error.type);

  const postExpense = (lines: [string, number][], paymentAccountId = 1000) =>
    post('/expenses', {
      exchangeRate: 1,
      paymentAccountId,
      referenceNo: faker.string.alphanumeric(10),
      publish: true,
      paymentDate: '2023-03-01',
      branchId: 1,
      categories: lines.map(([code, amount], index) => ({
        index: index + 1,
        expenseAccountId: id(code),
        amount,
        description: `Line ${index + 1}`,
      })),
    });

  type Line = [code: string, rate: number, extra?: object];

  const postInvoice = (lines: Line[], invoiceDate = '2023-03-01') =>
    post('/sale-invoices', {
      customerId,
      invoiceDate,
      dueDate: invoiceDate,
      invoiceNo: faker.string.uuid(),
      delivered: true,
      branchId: 1,
      warehouseId: 1,
      entries: lines.map(([code, rate, extra], index) => ({
        index: index + 1,
        sellAccountId: id(code),
        quantity: 1,
        rate,
        description: `Line ${index + 1}`,
        ...extra,
      })),
    });

  const postBill = (lines: Line[], billDate = '2023-03-01') =>
    post('/bills', {
      vendorId,
      billDate,
      dueDate: billDate,
      billNumber: faker.string.alphanumeric(10),
      open: true,
      branchId: 1,
      warehouseId: 1,
      entries: lines.map(([code, rate, extra], index) => ({
        index: index + 1,
        costAccountId: id(code),
        quantity: 1,
        rate,
        description: `Line ${index + 1}`,
        ...extra,
      })),
    });

  beforeAll(async () => {
    await cancelTransactionsLock();

    const currency = await getBaseCurrency();
    customerId = await createCustomer(currency);
    vendorId = await createVendor(currency);
    accounts = await fetchAccountsByCode();
  });

  describe('Expense', () => {
    it('pays down a loan', async () => {
      const res = await postExpense([
        [LOAN, 450],
        [EXPENSE, 50],
      ]).expect(201);
      const legs = await fetchLegs('Expense', res.body.id);

      expectBalanced(legs);
      expectLegs(legs, [
        { accountCode: '10001', credit: 500 },
        { accountCode: LOAN, debit: 450 },
        { accountCode: EXPENSE, debit: 50 },
      ]);
    });

    it('credits the negative lines of a payroll-style check', async () => {
      const res = await postExpense([
        [EXPENSE, 1000],
        [LOAN, -150.25],
        [TAX_PAYABLE, -100],
      ]).expect(201);
      const legs = await fetchLegs('Expense', res.body.id);

      expectBalanced(legs);
      expectLegs(legs, [
        { accountCode: '10001', credit: 749.75 },
        { accountCode: EXPENSE, debit: 1000 },
        { accountCode: LOAN, credit: 150.25, debit: 0 },
        { accountCode: TAX_PAYABLE, credit: 100, debit: 0 },
      ]);
    });

    it.each([
      ['zero', -100],
      ['negative', -150],
    ])('refuses a %s total', async (_label, amount) => {
      const res = await postExpense([
        [EXPENSE, 100],
        [LOAN, amount],
      ]).expect(400);

      expect(errorTypes(res)).toContain('total_amount_equals_zero');
    });

    it.each([
      ['receivable', AR],
      ['payable', AP],
    ])('refuses a line on the %s account', async (_label, code) => {
      const res = await postExpense([[code, 100]]).expect(400);

      expect(errorTypes(res)).toContain('expenses_account_has_invalid_type');
    });
  });

  describe('Invoice and bill', () => {
    it('posts invoice lines to a tax and an asset account', async () => {
      const res = await postInvoice([
        [INCOME, 600],
        [TAX_PAYABLE, 100],
        [EQUIPMENT, 300],
      ]).expect(201);
      const legs = await fetchLegs('SaleInvoice', res.body.id);

      expectBalanced(legs);
      expectLegs(legs, [
        { accountCode: AR, debit: 1000 },
        { accountCode: INCOME, credit: 600 },
        { accountCode: TAX_PAYABLE, credit: 100 },
        { accountCode: EQUIPMENT, credit: 300 },
      ]);
    });

    it('posts bill lines to a loan and an asset account', async () => {
      const res = await postBill([
        [EQUIPMENT, 800],
        [LOAN, 200],
      ]).expect(201);
      const legs = await fetchLegs('Bill', res.body.id);

      expectBalanced(legs);
      expectLegs(legs, [
        { accountCode: AP, credit: 1000 },
        { accountCode: EQUIPMENT, debit: 800 },
        { accountCode: LOAN, debit: 200 },
      ]);
    });

    it.each([
      ['receivable', AR],
      ['payable', AP],
    ])('refuses lines on the %s account', async (_label, code) => {
      const invoice = await postInvoice([[code, 100]]).expect(400);
      const bill = await postBill([[code, 100]]).expect(400);

      expect(errorTypes(invoice)).toContain('ENTRIES_ACCOUNT_TYPE_INVALID');
      expect(errorTypes(bill)).toContain('ENTRIES_ACCOUNT_TYPE_INVALID');
    });
  });

  describe('Negative lines', () => {
    let taxed: { taxRateId: number };

    beforeAll(async () => {
      taxed = { taxRateId: await createTaxRate(10) };
    });

    const taxLegs = (legs: Awaited<ReturnType<typeof fetchLegs>>) =>
      legs
        .filter((leg) => leg.accountCode === TAX_PAYABLE)
        .map((leg) => [legAmount(leg.debit), legAmount(leg.credit)])
        .sort((a, b) => a[0] - b[0]);

    // Taxed 1000 and taxed -200: 1000 + 100 - 200 - 20 = 880.
    it('debits the tax of a negative invoice line', async () => {
      const invoice = await postInvoice([
        [INCOME, 1000, taxed],
        [INCOME, -200, taxed],
      ]).expect(201);
      const legs = await fetchLegs('SaleInvoice', invoice.body.id);

      expectBalanced(legs);
      expect(legAmount(legs.find((l) => l.accountCode === AR).debit)).toBe(880);
      expect(taxLegs(legs)).toEqual([
        [0, 100],
        [20, 0],
      ]);

      const payment = await post('/payments-received', {
        customerId,
        paymentDate: '2023-03-02',
        exchangeRate: 1,
        referenceNo: faker.string.uuid(),
        depositAccountId: 1000,
        paymentReceiveNo: faker.string.uuid(),
        entries: [{ index: 1, invoiceId: invoice.body.id, paymentAmount: 440 }],
        branchId: 1,
      }).expect(201);
      const cash = await fetchLegs('PaymentReceive', payment.body.id, 'cash');

      expectBalanced(cash);
      expect(taxLegs(cash)).toEqual([
        [0, 50],
        [10, 0],
      ]);
    });

    it('credits the tax of a negative bill line', async () => {
      const bill = await postBill([
        [EXPENSE, 1000, taxed],
        [EXPENSE, -200, taxed],
      ]).expect(201);
      const legs = await fetchLegs('Bill', bill.body.id);

      expectBalanced(legs);
      expect(legAmount(legs.find((l) => l.accountCode === AP).credit)).toBe(
        880,
      );
      expect(taxLegs(legs)).toEqual([
        [0, 20],
        [100, 0],
      ]);

      const payment = await post('/bill-payments', {
        vendorId,
        paymentAccountId: 1000,
        paymentDate: '2023-03-02',
        paymentNumber: faker.string.uuid(),
        exchangeRate: 1,
        entries: [{ index: 1, billId: bill.body.id, paymentAmount: 440 }],
        branchId: 1,
      }).expect(201);
      const cash = await fetchLegs('BillPayment', payment.body.id, 'cash');

      expectBalanced(cash);
      expect(taxLegs(cash)).toEqual([
        [0, 10],
        [50, 0],
      ]);
    });

    it('refuses a bill below zero on create and on edit', async () => {
      const refused = await postBill([
        [EXPENSE, 100],
        [EXPENSE, -100.01],
      ]).expect(400);
      expect(errorTypes(refused)).toContain('BILL_TOTAL_NEGATIVE');

      const bill = await postBill([[EXPENSE, 100]]).expect(201);
      const edited = await request(app.getHttpServer())
        .put(`/bills/${bill.body.id}`)
        .set(authHeaders())
        .send({
          vendorId,
          billDate: '2023-03-01',
          dueDate: '2023-03-01',
          billNumber: faker.string.alphanumeric(10),
          branchId: 1,
          warehouseId: 1,
          entries: [
            {
              index: 1,
              costAccountId: id(EXPENSE),
              quantity: 1,
              rate: -1,
              description: 'Line 1',
            },
          ],
        })
        .expect(400);
      expect(errorTypes(edited)).toContain('BILL_TOTAL_NEGATIVE');
    });

    it('refuses an invoice below zero on create', async () => {
      const refused = await postInvoice([
        [INCOME, 100],
        [INCOME, -100.01],
      ]).expect(400);
      expect(errorTypes(refused)).toContain(
        'INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT',
      );

      await postInvoice([
        [INCOME, 100],
        [INCOME, -100],
      ]).expect(201);
    });

    it('refuses a negative line on a stock item', async () => {
      const item = await post('/items', {
        name: faker.string.uuid(),
        type: 'inventory',
        sellable: true,
        purchasable: true,
        sellPrice: 30,
        costPrice: 10,
        sellAccountId: id(INCOME),
        costAccountId: 1019,
        inventoryAccountId: 1007,
      }).expect(201);
      const stock = { itemId: item.body.id };

      const bill = await postBill([
        [EXPENSE, 100],
        [EXPENSE, -10, stock],
      ]).expect(400);
      const invoice = await postInvoice([
        [INCOME, 100],
        [INCOME, -10, stock],
      ]).expect(400);

      expect(errorTypes(bill)).toContain('ENTRIES_INVENTORY_ITEM_NEGATIVE');
      expect(errorTypes(invoice)).toContain('ENTRIES_INVENTORY_ITEM_NEGATIVE');
    });
  });

  describe('Mixed and removed tax', () => {
    let taxed: { taxRateId: number };

    beforeAll(async () => {
      taxed = { taxRateId: await createTaxRate(10) };
    });

    const documents = [
      {
        name: 'invoice',
        path: '/sale-invoices',
        type: 'SaleInvoice',
        party: AR,
        line: INCOME,
        accountKey: 'sellAccountId',
        create: (lines: Line[]) => postInvoice(lines),
        header: () => ({
          customerId,
          invoiceDate: '2023-03-01',
          dueDate: '2023-03-01',
          invoiceNo: faker.string.uuid(),
          delivered: true,
        }),
      },
      {
        name: 'bill',
        path: '/bills',
        type: 'Bill',
        party: AP,
        line: EXPENSE,
        accountKey: 'costAccountId',
        create: (lines: Line[]) => postBill(lines),
        header: () => ({
          vendorId,
          billDate: '2023-03-01',
          dueDate: '2023-03-01',
          billNumber: faker.string.alphanumeric(10),
          open: true,
        }),
      },
    ];

    describe.each(documents)('$name', (doc) => {
      const load = async (docId: number) =>
        (
          await request(app.getHttpServer())
            .get(`${doc.path}/${docId}`)
            .set(authHeaders())
            .expect(200)
        ).body;

      const edit = (docId: number, lines: object[]) =>
        request(app.getHttpServer())
          .put(`${doc.path}/${docId}`)
          .set(authHeaders())
          .send({
            ...doc.header(),
            branchId: 1,
            warehouseId: 1,
            entries: lines.map((line, index) => ({
              index: index + 1,
              [doc.accountKey]: id(doc.line),
              quantity: 1,
              description: `Line ${index + 1}`,
              ...line,
            })),
          });

      /** The posted party amount and tax, and the document's stored tax. */
      const amounts = async (docId: number) => {
        const legs = await fetchLegs(doc.type, docId);
        const sum = (code: string) =>
          legs
            .filter((leg) => leg.accountCode === code)
            .reduce(
              (t, l) => t + Math.abs(legAmount(l.debit) - legAmount(l.credit)),
              0,
            );
        expectBalanced(legs);

        return {
          party: sum(doc.party),
          tax: sum(TAX_PAYABLE),
          stored: Number((await load(docId)).tax_amount_withheld),
        };
      };

      const createMixed = async () => {
        const res = await doc.create([
          [doc.line, 1000, taxed],
          [doc.line, 200],
        ]);
        expect([res.status, errorTypes(res)]).toEqual([201, []]);
        return res.body.id;
      };

      it('posts a taxed and an untaxed line', async () => {
        expect(await amounts(await createMixed())).toEqual({
          party: 1300,
          tax: 100,
          stored: 100,
        });
      });

      it('drops the tax when an edit replaces the taxed lines', async () => {
        const res = await doc.create([[doc.line, 1000, taxed]]).expect(201);
        const edited = await edit(res.body.id, [{ rate: 1000 }]);

        expect([edited.status, errorTypes(edited)]).toEqual([200, []]);
        expect(await amounts(res.body.id)).toEqual({
          party: 1000,
          tax: 0,
          stored: 0,
        });
      });

      it('drops the tax when an edit clears the rate of a kept line', async () => {
        const res = await doc.create([[doc.line, 1000, taxed]]).expect(201);
        const [line] = (await load(res.body.id)).entries;
        const edited = await edit(res.body.id, [
          { id: line.id, rate: 1000, taxRateId: null },
        ]);

        expect([edited.status, errorTypes(edited)]).toEqual([200, []]);
        expect(await amounts(res.body.id)).toEqual({
          party: 1000,
          tax: 0,
          stored: 0,
        });
      });

      // A bill edit updates the kept lines; an invoice edit replaces every line.
      it('balances a kept line sent without a rate', async () => {
        const res = await doc.create([[doc.line, 1000, taxed]]).expect(201);
        const [line] = (await load(res.body.id)).entries;
        const edited = await edit(res.body.id, [{ id: line.id, rate: 2000 }]);

        expect([edited.status, errorTypes(edited)]).toEqual([200, []]);
        expect(await amounts(res.body.id)).toEqual(
          doc.type === 'Bill'
            ? { party: 2200, tax: 200, stored: 200 }
            : { party: 2000, tax: 0, stored: 0 },
        );
      });
    });
  });

  describe('Exact final payment', () => {
    // 3317.20 - 3280.00 is 37.19999... in floating point.
    const TOTAL = 3317.2;
    const FIRST = 3280;
    const REST = 37.2;

    const load = async (path: string, docId: number) =>
      (
        await request(app.getHttpServer())
          .get(`${path}/${docId}`)
          .set(authHeaders())
          .expect(200)
      ).body;

    const payInvoice = (invoiceId: number, paymentAmount: number) =>
      post('/payments-received', {
        customerId,
        paymentDate: '2023-03-02',
        exchangeRate: 1,
        referenceNo: faker.string.uuid(),
        depositAccountId: 1000,
        paymentReceiveNo: faker.string.uuid(),
        entries: [{ index: 1, invoiceId, paymentAmount }],
        branchId: 1,
      });

    const payBill = (billId: number, paymentAmount: number) =>
      post('/bill-payments', {
        vendorId,
        paymentAccountId: 1000,
        paymentDate: '2023-03-02',
        paymentNumber: faker.string.uuid(),
        exchangeRate: 1,
        entries: [{ index: 1, billId, paymentAmount }],
        branchId: 1,
      });

    const creditLine = async () => {
      const item = await post('/items', {
        name: `Service ${faker.string.uuid()}`,
        type: 'service',
        sellable: true,
        purchasable: true,
        sellAccountId: id(INCOME),
        costAccountId: id(EXPENSE),
        costPrice: 100,
        sellPrice: 100,
      }).expect(201);
      return { index: 1, itemId: Number(item.body.id), quantity: 1, rate: 100 };
    };

    /** Refuses one cent over the amount due, then accepts the exact amount. */
    const settle = async (
      pay: (amount: number) => request.Test,
      error: string,
      path: string,
      docId: number,
    ) => {
      const over = await pay(37.21).expect(400);
      expect(errorTypes(over)).toContain(error);

      const exact = await pay(REST);
      expect([exact.status < 300, errorTypes(exact)]).toEqual([true, []]);
      expect(Number((await load(path, docId)).due_amount)).toBe(0);
    };

    it('takes an invoice payment', async () => {
      const { body } = await postInvoice([[INCOME, TOTAL]]).expect(201);
      await payInvoice(body.id, FIRST).expect(201);

      await settle(
        (amount) => payInvoice(body.id, amount),
        'INVALID_PAYMENT_AMOUNT',
        '/sale-invoices',
        body.id,
      );
    });

    it('takes a bill payment', async () => {
      const { body } = await postBill([[EXPENSE, TOTAL]]).expect(201);
      await payBill(body.id, FIRST).expect(201);

      await settle(
        (amount) => payBill(body.id, amount),
        'INVALID_BILL_PAYMENT_AMOUNT',
        '/bills',
        body.id,
      );
    });

    it('takes a credit note applied to an invoice', async () => {
      const { body } = await postInvoice([[INCOME, TOTAL]]).expect(201);
      await payInvoice(body.id, FIRST).expect(201);
      const credit = await post('/credit-notes', {
        customerId,
        creditNoteDate: '2023-03-02',
        creditNoteNumber: faker.string.uuid(),
        open: true,
        entries: [await creditLine()],
        branchId: 1,
        warehouseId: 1,
      }).expect(201);

      await settle(
        (amount) =>
          post(`/credit-notes/${credit.body.id}/apply-invoices`, {
            entries: [{ invoiceId: body.id, amount }],
          }),
        'INVOICES_HAS_NO_REMAINING_AMOUNT',
        '/sale-invoices',
        body.id,
      );
    });

    it('sums the parts of a credit note applied to one invoice', async () => {
      const { body } = await postInvoice([[INCOME, 100]]).expect(201);
      const line = await creditLine();
      const credit = await post('/credit-notes', {
        customerId,
        creditNoteDate: '2023-03-02',
        creditNoteNumber: faker.string.uuid(),
        open: true,
        entries: [{ ...line, rate: 200 }],
        branchId: 1,
        warehouseId: 1,
      }).expect(201);
      const apply = (...amounts: number[]) =>
        post(`/credit-notes/${credit.body.id}/apply-invoices`, {
          entries: amounts.map((amount) => ({ invoiceId: body.id, amount })),
        });

      const refused = await apply(80, 80).expect(400);
      expect(errorTypes(refused)).toContain('INVOICES_HAS_NO_REMAINING_AMOUNT');

      const exact = await apply(60, 40);
      expect([exact.status < 300, errorTypes(exact)]).toEqual([true, []]);
      expect(Number((await load('/sale-invoices', body.id)).due_amount)).toBe(
        0,
      );
    });

    it('takes a vendor credit applied to a bill', async () => {
      const { body } = await postBill([[EXPENSE, TOTAL]]).expect(201);
      await payBill(body.id, FIRST).expect(201);
      const credit = await post('/vendor-credits', {
        vendorId,
        vendorCreditDate: '2023-03-02',
        vendorCreditNumber: faker.string.uuid(),
        exchangeRate: 1,
        open: true,
        entries: [await creditLine()],
        branchId: 1,
        warehouseId: 1,
      }).expect(201);

      await settle(
        (amount) =>
          post(`/vendor-credits/${credit.body.id}/apply-to-bills`, {
            entries: [{ billId: body.id, amount }],
          }),
        'BILLS_HAS_NO_REMAINING_AMOUNT',
        '/bills',
        body.id,
      );
    });

    it('splits a vendor credit over several bills', async () => {
      const first = await postBill([[EXPENSE, 100]]).expect(201);
      const second = await postBill([[EXPENSE, 80]]).expect(201);
      const credit = await post('/vendor-credits', {
        vendorId,
        vendorCreditDate: '2023-03-02',
        vendorCreditNumber: faker.string.uuid(),
        exchangeRate: 1,
        open: true,
        entries: [{ ...(await creditLine()), quantity: 3 }],
        branchId: 1,
        warehouseId: 1,
      }).expect(201);
      const apply = (...parts: [billId: number, amount: number][]) =>
        post(`/vendor-credits/${credit.body.id}/apply-to-bills`, {
          entries: parts.map(([billId, amount]) => ({ billId, amount })),
        });

      const over = await apply(
        [first.body.id, 60],
        [second.body.id, 80],
        [first.body.id, 40.01],
      ).expect(400);
      expect(errorTypes(over)).toContain('BILLS_HAS_NO_REMAINING_AMOUNT');

      const exact = await apply([first.body.id, 100], [second.body.id, 80]);
      expect([exact.status < 300, errorTypes(exact)]).toEqual([true, []]);
      for (const bill of [first, second]) {
        const { due_amount } = await load('/bills', bill.body.id);
        expect(Number(due_amount)).toBe(0);
      }
    });
  });

  describe('Edit of a paid invoice', () => {
    const REFUSED = 'INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT';

    const body = (rate: number, extra: object = {}) => ({
      customerId,
      invoiceDate: '2023-03-01',
      dueDate: '2023-03-01',
      invoiceNo: faker.string.uuid(),
      delivered: true,
      branchId: 1,
      warehouseId: 1,
      entries: [
        {
          index: 1,
          sellAccountId: id(INCOME),
          quantity: 1,
          rate,
          description: 'Line 1',
          ...extra,
        },
      ],
    });

    const edit = (invoiceId: number, dto: object) =>
      request(app.getHttpServer())
        .put(`/sale-invoices/${invoiceId}`)
        .set(authHeaders())
        .send(dto);

    const pay = (invoiceId: number, paymentAmount: number) =>
      post('/payments-received', {
        customerId,
        paymentDate: '2023-03-02',
        exchangeRate: 1,
        referenceNo: faker.string.uuid(),
        depositAccountId: 1000,
        paymentReceiveNo: faker.string.uuid(),
        entries: [{ index: 1, invoiceId, paymentAmount }],
        branchId: 1,
      }).expect(201);

    const expectRefused = async (invoiceId: number, dto: object) => {
      const refused = await edit(invoiceId, dto).expect(400);
      expect(errorTypes(refused)).toContain(REFUSED);
    };

    const expectAccepted = async (invoiceId: number, dto: object) => {
      const edited = await edit(invoiceId, dto);
      expect([edited.status < 300, errorTypes(edited)]).toEqual([true, []]);
      expectBalanced(await fetchLegs('SaleInvoice', invoiceId));
    };

    it('refuses a discount or adjustment below the paid amount', async () => {
      const { body: invoice } = await post('/sale-invoices', body(100));
      await pay(invoice.id, 60);

      const discount = { discountType: 'amount', discount: 40.01 };
      await expectRefused(invoice.id, { ...body(100), ...discount });
      await expectRefused(invoice.id, { ...body(100), adjustment: -40.01 });
      await expectAccepted(invoice.id, { ...body(100), adjustment: -40 });
      // The saved adjustment still counts when the edit doesn't send it.
      await expectRefused(invoice.id, body(99.99));
    });

    it('refuses a total below zero', async () => {
      const { body: invoice } = await post('/sale-invoices', body(100));

      await expectRefused(invoice.id, { ...body(100), adjustment: -100.01 });
      await expectAccepted(invoice.id, { ...body(100), adjustment: -100 });
    });

    it('takes an edit of an invoice paid in full with its tax', async () => {
      const taxed = { taxRateId: await createTaxRate(10) };
      const { body: invoice } = await post('/sale-invoices', body(100, taxed));
      await pay(invoice.id, 110);

      await expectAccepted(invoice.id, body(100, taxed));
      await expectRefused(invoice.id, body(99.99, taxed));
    });
  });

  it('edits a bill paid in full with its tax', async () => {
    const taxRateId = await createTaxRate(10);
    const body = (rate: number) => ({
      vendorId,
      billDate: '2023-03-01',
      dueDate: '2023-03-01',
      billNumber: faker.string.alphanumeric(10),
      open: true,
      branchId: 1,
      warehouseId: 1,
      entries: [
        {
          index: 1,
          costAccountId: id(EXPENSE),
          quantity: 1,
          rate,
          description: 'Line 1',
          taxRateId,
        },
      ],
    });
    const edit = (dto: object) =>
      request(app.getHttpServer())
        .put(`/bills/${bill.id}`)
        .set(authHeaders())
        .send(dto);

    const { body: bill } = await post('/bills', body(100)).expect(201);
    await post('/bill-payments', {
      vendorId,
      paymentAccountId: 1000,
      paymentDate: '2023-03-02',
      paymentNumber: faker.string.uuid(),
      exchangeRate: 1,
      entries: [{ index: 1, billId: bill.id, paymentAmount: 110 }],
      branchId: 1,
    }).expect(201);

    const same = await edit(body(100));
    expect([same.status, errorTypes(same)]).toEqual([200, []]);

    const refusal = 'BILL_AMOUNT_SMALLER_THAN_PAID_AMOUNT';
    expect(errorTypes(await edit(body(99.99)))).toContain(refusal);
    // The subtotal still covers the payment, the discounted total does not.
    const discounted = { ...body(110), discountType: 'amount', discount: 20 };
    expect(errorTypes(await edit(discounted))).toContain(refusal);
  });

  describe('Line account in another currency', () => {
    const INVALID = 'ENTRIES_ACCOUNT_CURRENCY_INVALID';
    let eurAccountId: number;
    let eurContacts: { customerId: number; vendorId: number };

    beforeAll(async () => {
      await enableMultiCurrency();
      const account = await post('/accounts', {
        name: `EUR Bank ${faker.string.alphanumeric(8)}`,
        accountType: 'bank',
        currencyCode: 'EUR',
      }).expect(201);
      eurAccountId = account.body.id;
      eurContacts = {
        customerId: await createCustomer('EUR'),
        vendorId: await createVendor('EUR'),
      };
    });

    const line = (field: string, accountId: number) => ({
      entries: [
        {
          index: 1,
          [field]: accountId,
          quantity: 1,
          rate: 100,
          description: 'Line 1',
        },
      ],
      exchangeRate: 1.1,
      branchId: 1,
      warehouseId: 1,
    });
    const documents: [string, (contacts: object, accountId: number) => any][] =
      [
        [
          '/sale-invoices',
          (contacts, accountId) => ({
            ...contacts,
            ...line('sellAccountId', accountId),
            invoiceDate: '2023-03-01',
            dueDate: '2023-03-01',
            invoiceNo: faker.string.uuid(),
            delivered: true,
          }),
        ],
        [
          '/bills',
          (contacts, accountId) => ({
            ...contacts,
            ...line('costAccountId', accountId),
            billDate: '2023-03-01',
            dueDate: '2023-03-01',
            billNumber: faker.string.alphanumeric(10),
            open: true,
          }),
        ],
      ];

    it.each(documents)('checks the lines of %s', async (path, document) => {
      const home = { customerId, vendorId };
      const refused = await post(path, document(home, eurAccountId));
      expect(errorTypes(refused)).toContain(INVALID);

      // The document's own currency and the home currency both stay allowed.
      const code = path === '/bills' ? EXPENSE : INCOME;
      for (const accountId of [eurAccountId, id(code)]) {
        const taken = await post(path, document(eurContacts, accountId));
        expect([taken.status, errorTypes(taken)]).toEqual([201, []]);
      }
    });

    it('checks the lines of an expense', async () => {
      const expense = (currencyCode: string, accountId: number) =>
        post('/expenses', {
          exchangeRate: 1,
          currencyCode,
          paymentAccountId: 1000,
          referenceNo: faker.string.alphanumeric(10),
          publish: true,
          paymentDate: '2023-03-01',
          branchId: 1,
          categories: [{ index: 1, expenseAccountId: accountId, amount: 10 }],
        });
      const refused = await expense(await getBaseCurrency(), eurAccountId);
      expect(errorTypes(refused)).toContain('EXPENSE_ACCOUNT_CURRENCY_INVALID');
      const taken = await expense(await getBaseCurrency(), id(EXPENSE));
      expect([taken.status, errorTypes(taken)]).toEqual([201, []]);
    });
  });

  describe('Reports of a part-paid invoice', () => {
    const range = { fromDate: '2036-04-01', toDate: '2036-04-30' };
    type Basis = 'cash' | 'accrual';

    const accountTotal = (nodes: any[], code: string) =>
      Number(
        collectAccountNodes(nodes).find((n) => Number(n.id) === id(code))?.total
          ?.amount ?? 0,
      );

    /** The balances the fixtures move, after checking the sheet balances. */
    const snapshot = async (basis: Basis) => {
      const sheet = (await fetchBalanceSheet({ ...range, basis } as any)).data;
      const profitLoss = await request(app.getHttpServer())
        .get('/reports/profit-loss-sheet')
        .query({ ...range, basis })
        .set(authHeaders())
        .expect(200);

      return {
        gap:
          findNodeTotal(sheet, 'ASSETS') -
          findNodeTotal(sheet, 'LIABILITY_EQUITY'),
        bank: accountTotal(sheet, '10001'),
        receivable: accountTotal(sheet, AR),
        equipment: accountTotal(sheet, EQUIPMENT),
        tax: accountTotal(sheet, TAX_PAYABLE),
        income: accountTotal(profitLoss.body.data, INCOME),
        taxOnProfitLoss: accountTotal(profitLoss.body.data, TAX_PAYABLE),
        netIncome: findNodeTotal(profitLoss.body.data, 'NET_INCOME'),
      };
    };

    type Snapshot = Awaited<ReturnType<typeof snapshot>>;
    let before: Record<Basis, Snapshot>;
    let after: Record<Basis, Snapshot>;

    beforeAll(async () => {
      before = {
        cash: await snapshot('cash'),
        accrual: await snapshot('accrual'),
      };
      const invoice = await postInvoice(
        [
          [INCOME, 600],
          [TAX_PAYABLE, 100],
          [EQUIPMENT, 300],
        ],
        '2036-04-10',
      ).expect(201);

      // Half of the invoice is paid.
      await post('/payments-received', {
        customerId,
        paymentDate: '2036-04-12',
        exchangeRate: 1,
        referenceNo: faker.string.uuid(),
        depositAccountId: 1000,
        paymentReceiveNo: faker.string.uuid(),
        entries: [{ index: 1, invoiceId: invoice.body.id, paymentAmount: 500 }],
        branchId: 1,
      }).expect(201);

      after = {
        cash: await snapshot('cash'),
        accrual: await snapshot('accrual'),
      };
    });

    const expectMoves = (basis: Basis, moves: Partial<Snapshot>) =>
      Object.entries(moves).forEach(([key, amount]) => {
        const moved = after[basis][key] - before[basis][key];
        expect(`${key} ${moved.toFixed(2)}`).toBe(
          `${key} ${amount.toFixed(2)}`,
        );
      });

    it('counts the paid half on the cash basis', () => {
      expectMoves('cash', {
        gap: 0,
        bank: 500,
        receivable: 0,
        equipment: -150,
        tax: 50,
        income: 300,
        taxOnProfitLoss: 0,
        netIncome: 300,
      });
      expect(after.cash.gap).toBeCloseTo(0, 2);
    });

    it('counts the whole invoice on the accrual basis', () => {
      expectMoves('accrual', {
        gap: 0,
        bank: 500,
        receivable: 500,
        equipment: -300,
        tax: 100,
        income: 600,
        taxOnProfitLoss: 0,
        netIncome: 600,
      });
      expect(after.accrual.gap).toBeCloseTo(0, 2);
    });
  });
});
