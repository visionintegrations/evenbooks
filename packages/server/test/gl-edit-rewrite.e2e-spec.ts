import type { Knex } from 'knex';
import { faker } from '@faker-js/faker';
import { ClsService } from 'nestjs-cls';
import request = require('supertest');
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { app, orgainzationId } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createVendor,
  expectBalanced,
  fetchLegs,
  getBaseCurrency,
  sumDebits,
} from './_utils/gl';

const CREATED_ON = '2023-01-01';
const EDITED_ON = '2023-02-05';

/** Runs work against the tenant database of the e2e company. */
const withTenant = <T>(work: (knex: Knex) => Promise<T>): Promise<T> => {
  const cls = app.get(ClsService);
  const tenantKnex = app.get<() => Knex>(TENANCY_DB_CONNECTION);
  return cls.run(async () => {
    cls.set('organizationId', orgainzationId);
    await cls.resolveProxyProviders();
    return work(tenantKnex());
  });
};

const send = (
  method: 'post' | 'put',
  path: string,
  body: Record<string, any> = {},
) => request(app.getHttpServer())[method](path).set(authHeaders()).send(body);

const create = async (path: string, body: Record<string, any>) => {
  const res = await send('post', path, body).expect(201);
  return parseInt(res.body.id, 10);
};

/** Asserts the journal balances on each basis and has the total and the date. */
const expectLedger = async (
  referenceType: string,
  id: number,
  total: number,
  date: string,
) => {
  const accrual = await fetchLegs(referenceType, id, 'accrual');
  const cash = await fetchLegs(referenceType, id, 'cash');

  expectBalanced(accrual);
  expectBalanced(cash);
  expect(sumDebits(accrual)).toBeCloseTo(total, 2);
  const dates = await withTenant((knex) =>
    knex
      .raw(
        "SELECT DISTINCT DATE_FORMAT(DATE, '%Y-%m-%d') AS POSTED_ON FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = ? AND REFERENCE_ID = ? AND COALESCE(COSTABLE, 0) = 0",
        [referenceType, id],
      )
      .then((result) => result[0].map((row: any) => Object.values(row)[0])),
  );
  expect(dates).toEqual([date]);
};

const expectNoLedger = async (referenceType: string, id: number) =>
  expect(await fetchLegs(referenceType, id)).toEqual([]);

/** Quantity and date of the stock movements a document wrote. */
const readStock = (transactionType: string, id: number) =>
  withTenant((knex) =>
    knex
      .raw(
        "SELECT QUANTITY AS Q, DATE_FORMAT(DATE, '%Y-%m-%d') AS D FROM INVENTORY_TRANSACTIONS WHERE TRANSACTION_TYPE = ? AND TRANSACTION_ID = ? ORDER BY ID",
        [transactionType, id],
      )
      .then((result) =>
        result[0].map((row: any) => {
          const [quantity, date] = Object.values(row);
          return { quantity: Number(quantity), date };
        }),
      ),
  );

describe('Edited documents rewrite their ledger entries (e2e)', () => {
  let customerId: number;
  let vendorId: number;
  let itemId: number;
  let stockItemId: number;

  const location = { branchId: 1, warehouseId: 1 };
  const line = (rate: number, quantity = 1, index = 1) => ({
    index,
    itemId,
    quantity,
    rate,
    description: 'GL edit test',
  });

  beforeAll(async () => {
    await cancelTransactionsLock();
    const baseCurrency = await getBaseCurrency();
    customerId = await createCustomer(baseCurrency);
    vendorId = await createVendor(baseCurrency);
    itemId = await createServiceItem();
    stockItemId = await create('/items', {
      name: `GL edit stock ${faker.string.alphanumeric(10)}`,
      type: 'inventory',
      sellable: true,
      purchasable: true,
      sellAccountId: 1026,
      costAccountId: 1019,
      inventoryAccountId: 1007,
      costPrice: 10,
      sellPrice: 100,
    });
  });

  interface DocumentCase {
    path: string;
    referenceType: string;
    /** The flag that posts the document; left out of the body for a draft. */
    postFlag: string;
    body: (
      no: string,
      date: string,
      lines: Record<string, any>[],
    ) => Record<string, any>;
  }

  const documents: Record<string, DocumentCase> = {
    'credit note': {
      path: '/credit-notes',
      referenceType: 'CreditNote',
      postFlag: 'open',
      body: (no, date, entries) => ({
        customerId,
        creditNoteDate: date,
        creditNoteNumber: no,
        entries,
        ...location,
      }),
    },
    'vendor credit': {
      path: '/vendor-credits',
      referenceType: 'VendorCredit',
      postFlag: 'open',
      body: (no, date, entries) => ({
        vendorId,
        exchangeRate: 1,
        vendorCreditDate: date,
        vendorCreditNumber: no,
        entries,
        ...location,
      }),
    },
    invoice: {
      path: '/sale-invoices',
      referenceType: 'SaleInvoice',
      postFlag: 'delivered',
      body: (no, date, entries) => ({
        customerId,
        invoiceDate: date,
        dueDate: '2023-03-01',
        invoiceNo: no,
        entries,
        ...location,
      }),
    },
    'sales receipt': {
      path: '/sale-receipts',
      referenceType: 'SaleReceipt',
      postFlag: 'closed',
      body: (no, date, entries) => ({
        customerId,
        depositAccountId: 1000,
        receiptDate: date,
        receiptNumber: no,
        entries,
        ...location,
      }),
    },
    bill: {
      path: '/bills',
      referenceType: 'Bill',
      postFlag: 'open',
      body: (no, date, entries) => ({
        vendorId,
        billDate: date,
        dueDate: '2023-03-01',
        billNumber: no,
        entries,
        ...location,
      }),
    },
    expense: {
      path: '/expenses',
      referenceType: 'Expense',
      postFlag: 'publish',
      body: (no, date, entries) => ({
        exchangeRate: 1,
        paymentAccountId: 1000,
        referenceNo: no,
        paymentDate: date,
        categories: entries.map(({ index, rate, quantity }) => ({
          index,
          expenseAccountId: 1021,
          amount: rate * quantity,
        })),
        branchId: 1,
      }),
    },
    'journal entry': {
      path: '/manual-journals',
      referenceType: 'Journal',
      postFlag: 'publish',
      body: (no, date, entries) => ({
        date,
        journalNumber: no,
        entries: entries.flatMap(({ index, rate, quantity }) => [
          {
            index: index * 2 - 1,
            credit: rate * quantity,
            debit: 0,
            accountId: 1003,
          },
          {
            index: index * 2,
            credit: 0,
            debit: rate * quantity,
            accountId: 1004,
          },
        ]),
      }),
    },
  };

  describe.each(Object.keys(documents))('%s', (name) => {
    const { path, referenceType, postFlag, body } = documents[name];
    const before = () => [line(100)];
    // 2 x 125.50 + 1 x 30 = 281.
    const after = () => [line(125.5, 2), line(30, 1, 2)];

    it.each([
      ['with the post flag', true],
      ['without the post flag', false],
    ])('rewrites the journal of a posted one, %s', async (_label, sendFlag) => {
      const no = faker.string.alphanumeric(12);
      const id = await create(path, {
        ...body(no, CREATED_ON, before()),
        [postFlag]: true,
      });
      await expectLedger(referenceType, id, 100, CREATED_ON);

      await send('put', `${path}/${id}`, {
        ...body(no, EDITED_ON, after()),
        ...(sendFlag && { [postFlag]: true }),
      }).expect(200);

      await expectLedger(referenceType, id, 281, EDITED_ON);
    });

    it('keeps an edited draft unposted, and posts it once the edit asks for it', async () => {
      const no = faker.string.alphanumeric(12);
      const id = await create(path, {
        ...body(no, CREATED_ON, before()),
        [postFlag]: false,
      });
      await expectNoLedger(referenceType, id);

      await send('put', `${path}/${id}`, {
        ...body(no, EDITED_ON, after()),
        [postFlag]: false,
      }).expect(200);
      await expectNoLedger(referenceType, id);

      await send('put', `${path}/${id}`, {
        ...body(no, EDITED_ON, after()),
        [postFlag]: true,
      }).expect(200);
      await expectLedger(referenceType, id, 281, EDITED_ON);
    });
  });

  it.each([
    {
      name: 'payment received',
      path: '/payments-received',
      referenceType: 'PaymentReceive',
      source: () =>
        create('/sale-invoices', {
          ...documents.invoice.body(faker.string.alphanumeric(12), CREATED_ON, [
            line(100),
          ]),
          delivered: true,
        }),
      body: (sourceId: number, no: string, date: string, amount: number) => ({
        customerId,
        paymentDate: date,
        exchangeRate: 1,
        depositAccountId: 1000,
        paymentReceiveNo: no,
        entries: [{ index: 1, invoiceId: sourceId, paymentAmount: amount }],
        branchId: 1,
      }),
    },
    {
      name: 'bill payment',
      path: '/bill-payments',
      referenceType: 'BillPayment',
      source: () =>
        create('/bills', {
          ...documents.bill.body(faker.string.alphanumeric(12), CREATED_ON, [
            line(100),
          ]),
          open: true,
        }),
      body: (sourceId: number, no: string, date: string, amount: number) => ({
        vendorId,
        paymentAccountId: 1000,
        paymentDate: date,
        exchangeRate: 1,
        paymentNumber: no,
        entries: [{ billId: sourceId, paymentAmount: amount }],
        branchId: 1,
      }),
    },
  ])('rewrites the journal of an edited $name', async (payment) => {
    const { path, referenceType, body } = payment;
    const no = faker.string.alphanumeric(12);
    const sourceId = await payment.source();
    const id = await create(path, body(sourceId, no, CREATED_ON, 40));
    await expectLedger(referenceType, id, 40, CREATED_ON);

    await send(
      'put',
      `${path}/${id}`,
      body(sourceId, no, EDITED_ON, 75.25),
    ).expect(200);
    await expectLedger(referenceType, id, 75.25, EDITED_ON);
  });

  it('rewrites the journal of an edited inventory adjustment', async () => {
    const body = (date: string, quantity: number, cost: number) => ({
      date,
      type: 'increment',
      adjustmentAccountId: 1001,
      reason: 'GL edit test',
      referenceNo: faker.string.alphanumeric(10),
      itemId: stockItemId,
      quantity,
      cost,
      publish: true,
      ...location,
    });
    const id = await create(
      '/inventory-adjustments/quick',
      body(CREATED_ON, 2, 10),
    );
    await expectLedger('InventoryAdjustment', id, 20, CREATED_ON);

    await send(
      'put',
      `/inventory-adjustments/${id}`,
      body(EDITED_ON, 5, 12),
    ).expect(200);
    await expectLedger('InventoryAdjustment', id, 60, EDITED_ON);
  });

  describe.each(['credit note', 'vendor credit'])('%s stock', (name) => {
    const { path, referenceType, body } = documents[name];
    const stockLine = (quantity: number) => [
      { ...line(100, quantity), itemId: stockItemId },
    ];

    it('rewrites the stock movements of an open one', async () => {
      // Stock on hand, so a vendor credit has goods to return.
      await create('/bills', {
        ...documents.bill.body(
          faker.string.alphanumeric(12),
          CREATED_ON,
          stockLine(20),
        ),
        open: true,
      });
      const no = faker.string.alphanumeric(12);
      const id = await create(path, {
        ...body(no, CREATED_ON, stockLine(1)),
        open: true,
      });
      expect(await readStock(referenceType, id)).toEqual([
        { quantity: 1, date: CREATED_ON },
      ]);

      await send(
        'put',
        `${path}/${id}`,
        body(no, EDITED_ON, stockLine(3)),
      ).expect(200);
      expect(await readStock(referenceType, id)).toEqual([
        { quantity: 3, date: EDITED_ON },
      ]);
    });
  });

  it('rewrites the stock movements of a fully refunded credit note', async () => {
    const { path, referenceType, body } = documents['credit note'];
    const no = faker.string.alphanumeric(12);
    const stockLine = (quantity: number, rate: number) => [
      { ...line(rate, quantity), itemId: stockItemId },
    ];
    const id = await create(path, {
      ...body(no, CREATED_ON, stockLine(1, 100)),
      open: true,
    });
    await create(`${path}/${id}/refunds`, {
      fromAccountId: 1000,
      amount: 100,
      date: CREATED_ON,
      exchangeRate: 1,
      referenceNo: no,
      description: 'GL edit test',
    });

    await send(
      'put',
      `${path}/${id}`,
      body(no, EDITED_ON, stockLine(2, 50)),
    ).expect(200);
    await expectLedger(referenceType, id, 100, EDITED_ON);
    expect(await readStock(referenceType, id)).toEqual([
      { quantity: 2, date: EDITED_ON },
    ]);
  });
});
