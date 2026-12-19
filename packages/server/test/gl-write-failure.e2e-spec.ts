import type { Knex } from 'knex';
import { faker } from '@faker-js/faker';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import request = require('supertest');
import { events } from '@/common/events/events';
import { BillPaymentBillSync } from '@/modules/BillPayments/commands/BillPaymentBillSync.service';
import { RefundSyncCreditNoteBalanceService } from '@/modules/CreditNoteRefunds/commands/RefundSyncCreditNoteBalance';
import { LandedCostSyncCostTransactions } from '@/modules/EE/BillLandedCosts/commands/LandedCostSyncCostTransactions.service';
import { LedgerEntriesStorageService } from '@/modules/Ledger/LedgerEntriesStorage.service';
import { InvoiceCostGLEntriesSubscriber } from '@/modules/SaleInvoices/subscribers/InvoiceCostGLEntriesSubscriber';
import { SaleReceiptCostGLEntriesSubscriber } from '@/modules/SaleReceipts/subscribers/SaleReceiptCostGLEntriesSubscriber';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { app, orgainzationId } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createVendor,
  getBaseCurrency,
} from './_utils/gl';

const FAILURE = 'Forced ledger write failure (e2e)';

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

/**
 * Saves the first ledger entry for real and fails on the second one, so a
 * swallowed error would leave the document with half of its journal.
 */
const failOnSecondLedgerEntry = () => {
  const storage = app.get(LedgerEntriesStorageService, {
    strict: false,
  }) as any;
  const saveEntry = storage.saveEntry;
  let calls = 0;
  return jest.spyOn(storage, 'saveEntry').mockImplementation((...args) => {
    calls += 1;
    if (calls > 1) return Promise.reject(new Error(FAILURE));
    return saveEntry(...args);
  });
};

describe('Failed ledger write rolls the document back (e2e)', () => {
  let customerId: number;
  let vendorId: number;
  let itemId: number;
  let inventoryItemId: number;

  beforeAll(async () => {
    await cancelTransactionsLock();
    const baseCurrency = await getBaseCurrency();
    customerId = await createCustomer(baseCurrency);
    vendorId = await createVendor(baseCurrency);
    itemId = await createServiceItem();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const lines = (rate: number) => [
    { index: 1, itemId, quantity: 1, rate, description: 'GL failure test' },
  ];
  const location = { branchId: 1, warehouseId: 1 };

  // `no` goes into the column `key`, which identifies the document's row.
  const documents: Record<
    string,
    {
      path: string;
      table: string;
      key: string;
      referenceType: string;
      body: (no: string, amount: number) => Record<string, any>;
      /** Overrides for the document the edit test starts from. */
      editFrom?: Record<string, any>;
    }
  > = {
    bill: {
      path: '/bills',
      table: 'bills',
      key: 'bill_number',
      referenceType: 'Bill',
      body: (no, rate) => ({
        vendorId,
        billDate: '2023-01-01',
        dueDate: '2023-02-01',
        billNumber: no,
        open: true,
        entries: lines(rate),
        ...location,
      }),
    },
    'sales receipt': {
      path: '/sale-receipts',
      table: 'sales_receipts',
      key: 'receipt_number',
      referenceType: 'SaleReceipt',
      body: (no, rate) => ({
        customerId,
        depositAccountId: 1000,
        receiptDate: '2023-01-01',
        receiptNumber: no,
        closed: true,
        entries: lines(rate),
        ...location,
      }),
    },
    invoice: {
      path: '/sale-invoices',
      table: 'sales_invoices',
      key: 'invoice_no',
      referenceType: 'SaleInvoice',
      body: (no, rate) => ({
        customerId,
        invoiceDate: '2023-01-01',
        dueDate: '2023-02-01',
        invoiceNo: no,
        delivered: true,
        entries: lines(rate),
        ...location,
      }),
    },
    expense: {
      path: '/expenses',
      table: 'expenses_transactions',
      key: 'reference_no',
      referenceType: 'Expense',
      body: (no, amount) => ({
        exchangeRate: 1,
        paymentAccountId: 1000,
        referenceNo: no,
        publish: true,
        paymentDate: '2023-01-01',
        categories: [{ index: 1, expenseAccountId: 1021, amount }],
        branchId: 1,
      }),
    },
    'credit note': {
      path: '/credit-notes',
      table: 'credit_notes',
      key: 'credit_note_number',
      referenceType: 'CreditNote',
      body: (no, rate) => ({
        customerId,
        creditNoteDate: '2023-01-01',
        creditNoteNumber: no,
        open: true,
        entries: lines(rate),
        ...location,
      }),
      // The edit publishes a draft: an edit of an already open credit note
      // does not reach the ledger writer (its edited payload has no openedAt).
      editFrom: { open: false },
    },
    'vendor credit': {
      path: '/vendor-credits',
      table: 'vendor_credits',
      key: 'vendor_credit_number',
      referenceType: 'VendorCredit',
      body: (no, rate) => ({
        vendorId,
        exchangeRate: 1,
        vendorCreditDate: '2023-01-01',
        vendorCreditNumber: no,
        open: true,
        entries: lines(rate),
        ...location,
      }),
    },
    'journal entry': {
      path: '/manual-journals',
      table: 'manual_journals',
      key: 'journal_number',
      referenceType: 'Journal',
      body: (no, amount) => ({
        date: '2023-01-01',
        journalNumber: no,
        publish: true,
        entries: [
          { index: 1, credit: amount, debit: 0, accountId: 1003 },
          { index: 2, credit: 0, debit: amount, accountId: 1004 },
        ],
      }),
    },
  };

  /** The document row, its ledger rows and its contacts' balances. */
  const readState = (
    { table, key, referenceType }: (typeof documents)[string],
    no: string,
  ) =>
    withTenant(async (knex) => {
      const rows = await knex.raw('SELECT * FROM ?? WHERE ?? = ?', [
        table,
        key,
        no,
      ]);
      const ledger = await knex.raw(
        'SELECT ID, REFERENCE_ID, ACCOUNT_ID, DEBIT, CREDIT, BASIS FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = ? AND COALESCE(COSTABLE, 0) = 0 ORDER BY ID',
        [referenceType],
      );
      const balances = await knex.raw(
        'SELECT ID, BALANCE FROM CONTACTS WHERE ID IN (?, ?) ORDER BY ID',
        [customerId, vendorId],
      );
      return { rows: rows[0], ledger: ledger[0], balances: balances[0] };
    });

  describe.each(Object.keys(documents))('%s', (name) => {
    const document = documents[name];
    const post = (body: Record<string, any>) =>
      request(app.getHttpServer())
        .post(document.path)
        .set(authHeaders())
        .send(body);

    it('create: the request fails and nothing is saved', async () => {
      const no = faker.string.alphanumeric(12);
      const before = await readState(document, no);
      const spy = failOnSecondLedgerEntry();

      const res = await post(document.body(no, 100));

      expect(spy).toHaveBeenCalledTimes(2);
      expect(res.status).toBe(500);
      const after = await readState(document, no);
      expect(after.rows).toEqual([]);
      expect(after).toEqual(before);

      // The same document saves once the ledger accepts it again.
      spy.mockRestore();
      await post(document.body(no, 100)).expect(201);
      const saved = await readState(document, no);
      expect(saved.rows).toHaveLength(1);
      expect(saved.ledger.length).toBeGreaterThan(before.ledger.length);
    });

    it('edit: the request fails and the old document and journal stay', async () => {
      const no = faker.string.alphanumeric(12);
      const created = await post({
        ...document.body(no, 100),
        ...document.editFrom,
      }).expect(201);
      const before = await readState(document, no);
      expect(before.rows).toHaveLength(1);
      const spy = failOnSecondLedgerEntry();

      const res = await request(app.getHttpServer())
        .put(`${document.path}/${created.body.id}`)
        .set(authHeaders())
        .send(document.body(no, 250));

      expect(spy).toHaveBeenCalledTimes(2);
      expect(res.status).toBe(500);
      expect(await readState(document, no)).toEqual(before);
    });
  });

  // Documents that also move an amount of the document they settle: the failed
  // request must leave that amount alone too. The `sync` is what moves it.
  describe('documents that settle another document', () => {
    type SyncTarget = { service: any; method: string };

    const send = async (path: string, body: Record<string, any>) => {
      const res = await request(app.getHttpServer())
        .post(path)
        .set(authHeaders())
        .send(body);
      expect({ path, status: res.status, body: res.body }).toMatchObject({
        status: 201,
      });
      return Number((res.body.data ?? res.body).id);
    };

    beforeAll(async () => {
      await request(app.getHttpServer())
        .put('/settings')
        .set(authHeaders())
        .send({
          options: [{ group: 'features', key: 'landed_cost', value: 1 }],
        })
        .expect(200);
      inventoryItemId = await send('/items', {
        name: `GL failure ${faker.string.alphanumeric(12)}`,
        type: 'inventory',
        sellable: true,
        purchasable: true,
        sellAccountId: 1026,
        costAccountId: 1019,
        inventoryAccountId: 1007,
        costPrice: 100,
        sellPrice: 100,
      });
    });

    const firstEntryId = async (billId: number): Promise<number> =>
      withTenant(async (knex) => {
        const [rows] = await knex.raw(
          "SELECT ID AS id FROM ITEMS_ENTRIES WHERE REFERENCE_TYPE = 'Bill' AND REFERENCE_ID = ?",
          [billId],
        );
        return rows[0].id;
      });
    const createBill = (entry: Record<string, any> = {}) =>
      send('/bills', {
        ...documents.bill.body(faker.string.alphanumeric(12), 100),
        entries: [{ ...lines(100)[0], ...entry }],
      });

    /** Every row the request may touch; a rollback keeps all of them. */
    const snapshot = (
      tables: string[],
      settled: { table: string; id: number; column: string },
    ) =>
      withTenant(async (knex) => {
        const rows = async (sql: string, bindings: any[]) =>
          (await knex.raw(sql, bindings))[0];
        const counts = {};
        for (const table of [...tables, 'accounts_transactions']) {
          const [{ count }] = await rows('SELECT COUNT(*) AS count FROM ??', [
            table,
          ]);
          counts[table] = Number(count);
        }
        const [{ amount }] = await rows(
          'SELECT ?? AS amount FROM ?? WHERE ID = ?',
          [settled.column, settled.table, settled.id],
        );
        return {
          counts,
          settledAmount: Number(amount),
          accounts: await rows(
            'SELECT ID, AMOUNT FROM ACCOUNTS ORDER BY ID',
            [],
          ),
          contacts: await rows(
            'SELECT ID, BALANCE FROM CONTACTS WHERE ID IN (?, ?) ORDER BY ID',
            [customerId, vendorId],
          ),
        };
      });

    const cases: Record<
      string,
      {
        tables: string[];
        sync: SyncTarget;
        prepare: () => Promise<{
          settled: { table: string; id: number; column: string };
          path: string;
          body: Record<string, any>;
        }>;
      }
    > = {
      'payment made': {
        tables: ['bills_payments', 'bills_payments_entries'],
        sync: {
          service: BillPaymentBillSync,
          method: 'saveChangeBillsPaymentAmount',
        },
        prepare: async () => {
          const id = await createBill();
          return {
            settled: { table: 'bills', id, column: 'payment_amount' },
            path: '/bill-payments',
            body: {
              vendorId,
              paymentAccountId: 1000,
              paymentDate: '2023-01-02',
              paymentNumber: faker.string.alphanumeric(12),
              branchId: 1,
              entries: [{ billId: id, paymentAmount: 40 }],
            },
          };
        },
      },
      'credit note refund': {
        tables: ['refund_credit_note_transactions'],
        sync: {
          service: RefundSyncCreditNoteBalanceService,
          method: 'incrementCreditNoteRefundAmount',
        },
        prepare: async () => {
          const id = await send(
            '/credit-notes',
            documents['credit note'].body(faker.string.alphanumeric(12), 100),
          );
          return {
            settled: { table: 'credit_notes', id, column: 'refunded_amount' },
            path: `/credit-notes/${id}/refunds`,
            body: {
              fromAccountId: 1000,
              amount: 40,
              exchangeRate: 1,
              referenceNo: faker.string.alphanumeric(12),
              date: '2023-01-02',
            },
          };
        },
      },
      'landed cost': {
        tables: ['bill_located_costs', 'bill_located_cost_entries'],
        sync: {
          service: LandedCostSyncCostTransactions,
          method: 'incrementLandedCostAmount',
        },
        prepare: async () => {
          const goods = { itemId: inventoryItemId };
          const costBillId = await createBill({ ...goods, landedCost: true });
          const billId = await createBill(goods);
          const costEntryId = await firstEntryId(costBillId);
          return {
            settled: {
              table: 'items_entries',
              id: costEntryId,
              column: 'allocated_cost_amount',
            },
            path: `/landed-cost/bills/${billId}/allocate`,
            body: {
              transactionId: costBillId,
              transactionType: 'Bill',
              transactionEntryId: costEntryId,
              allocationMethod: 'value',
              description: 'GL failure test',
              items: [{ entryId: await firstEntryId(billId), cost: 40 }],
            },
          };
        },
      },
    };

    const failOnSync = ({ service, method }: SyncTarget) =>
      jest
        .spyOn(app.get(service, { strict: false }) as any, method)
        .mockRejectedValue(new Error(FAILURE));

    describe.each(Object.keys(cases))('%s', (name) => {
      const { tables, sync, prepare } = cases[name];

      it.each([
        ['ledger write', failOnSecondLedgerEntry, 2],
        ['amount sync', () => failOnSync(sync), 1],
      ])(
        'a failed %s fails the request and saves nothing',
        async (_failure, forceFailure, calls) => {
          const { settled, path, body } = await prepare();
          const before = await snapshot(tables, settled);
          expect(before.settledAmount).toBe(0);
          const spy = forceFailure();

          const res = await request(app.getHttpServer())
            .post(path)
            .set(authHeaders())
            .send(body);

          expect(spy).toHaveBeenCalledTimes(calls);
          expect(res.status).toBe(500);
          expect(await snapshot(tables, settled)).toEqual(before);

          // The same request saves once nothing fails any more.
          spy.mockRestore();
          await send(path, body);
          const saved = await snapshot(tables, settled);
          expect(saved.settledAmount).toBe(40);
          expect(saved.counts[tables[0]]).toBe(before.counts[tables[0]] + 1);
        },
      );
    });
  });

  it('cost job: a failed cost writer keeps the old cost entries', async () => {
    const date = '2099-01-01';
    const note = `cost rollback ${faker.string.alphanumeric(12)}`;
    const ids = (knex: Knex | Knex.Transaction, text: string) =>
      knex
        .raw('SELECT ID FROM ACCOUNTS_TRANSACTIONS WHERE NOTE = ?', [text])
        .then((result) => result[0].length);
    const insertRow = (knex: Knex | Knex.Transaction, text: string) =>
      knex.raw(
        'INSERT INTO ACCOUNTS_TRANSACTIONS (ACCOUNT_ID, DEBIT, CREDIT, REFERENCE_TYPE, REFERENCE_ID, DATE, COSTABLE, NOTE) VALUES (1000, 0, 0, ?, 0, ?, 1, ?)',
        ['SaleInvoice', date, text],
      );

    await withTenant(async (knex) => {
      await insertRow(knex, note);
      try {
        // One writer saves inside the transaction, the other one fails.
        const writer = jest
          .spyOn(
            InvoiceCostGLEntriesSubscriber.prototype,
            'writeInvoicesCostEntriesOnCostLotsWritten',
          )
          .mockImplementation(async ({ trx }) => {
            await insertRow(trx, `${note} new`);
          });
        const failing = jest
          .spyOn(
            SaleReceiptCostGLEntriesSubscriber.prototype,
            'writeReceiptsCostEntriesOnCostLotsWritten',
          )
          .mockRejectedValue(new Error(FAILURE));

        // The job processor emits this event and must see the failure, so the
        // job fails instead of reporting a finished cost run.
        await expect(
          app
            .get(EventEmitter2)
            .emitAsync(events.inventory.onComputeItemCostJobCompleted, {
              startingDate: new Date(`${date}T00:00:00Z`),
              itemId,
              organizationId: orgainzationId,
            }),
        ).rejects.toThrow(FAILURE);

        expect(writer).toHaveBeenCalledTimes(1);
        expect(failing).toHaveBeenCalledTimes(1);
        expect(await ids(knex, note)).toBe(1);
        expect(await ids(knex, `${note} new`)).toBe(0);
      } finally {
        await knex.raw('DELETE FROM ACCOUNTS_TRANSACTIONS WHERE NOTE LIKE ?', [
          `${note}%`,
        ]);
      }
    });
  });
});
