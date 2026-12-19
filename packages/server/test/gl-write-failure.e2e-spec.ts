import type { Knex } from 'knex';
import { faker } from '@faker-js/faker';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import request = require('supertest');
import { events } from '@/common/events/events';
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
