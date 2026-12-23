import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Knex } from 'knex';
import { faker } from '@faker-js/faker';
import { ClsService } from 'nestjs-cls';
import request = require('supertest');
import { LedgerClickHouseSink } from '@/modules/Analytics/services/LedgerClickHouseSink.service';
import { LedgerEntriesStorageService } from '@/modules/Ledger/LedgerEntriesStorage.service';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { authHeaders, cancelTransactionsLock } from './_utils/gl';

describe('Import (e2e)', () => {
  it('/import/sample (GET)', () => {
    return request(app.getHttpServer())
      .get('/import/sample')
      .query({ resource: 'items', format: 'csv' })
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .expect(200);
  });

  describe('rows of one file', () => {
    const FAILURE = 'Forced ledger write failure (e2e)';
    const AMOUNTS = [101, 102, 103];
    const FAILED_AMOUNT = 102;

    let refs: string[];

    const staticDirname = global.__static_dirname;
    let uploadsDirname: string;

    // The uploaded files go to a folder that is removed after the tests.
    beforeAll(async () => {
      uploadsDirname = mkdtempSync(join(tmpdir(), 'evenbooks-import-'));
      mkdirSync(join(uploadsDirname, 'imports'));
      global.__static_dirname = uploadsDirname;
      await cancelTransactionsLock();
    });

    afterAll(() => {
      global.__static_dirname = staticDirname;
      rmSync(uploadsDirname, { recursive: true, force: true });
    });

    beforeEach(() => {
      refs = AMOUNTS.map(() => faker.string.alphanumeric(12));
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Uploads an expenses file with a row per amount, and maps its columns. */
    const uploadExpenses = async (): Promise<string> => {
      const csv = [
        'Date,Reference,Payment Account,Expense Account,Amount,Publish',
        ...AMOUNTS.map(
          (amount, i) => `2023-01-01,${refs[i]},Petty Cash,Rent,${amount},T`,
        ),
      ].join('\n');
      const upload = await request(app.getHttpServer())
        .post('/import/file')
        .set(authHeaders())
        .field('resource', 'Expense')
        .attach('file', Buffer.from(csv), {
          filename: 'expenses.csv',
          contentType: 'text/csv',
        })
        .expect(200);
      const importId = upload.body.import.import_id;

      await request(app.getHttpServer())
        .post(`/import/${importId}/mapping`)
        .set(authHeaders())
        .send({
          mapping: [
            { from: 'Date', to: 'paymentDate', dateFormat: 'YYYY-MM-DD' },
            { from: 'Reference', to: 'referenceNo' },
            { from: 'Payment Account', to: 'paymentAccountId' },
            {
              group: 'categories',
              from: 'Expense Account',
              to: 'expenseAccountId',
            },
            { group: 'categories', from: 'Amount', to: 'amount' },
            { from: 'Publish', to: 'publish' },
          ],
        })
        .expect(200);
      return importId;
    };

    const runImport = (importId: string) =>
      request(app.getHttpServer())
        .post(`/import/${importId}/import`)
        .set(authHeaders());

    /**
     * Saves the first ledger entry of the failing row for real, then calls
     * `fail` on its second one. The entries of the other rows are all saved.
     * Counts the entries of expenses only: cost jobs that an earlier test file
     * left in the queue run here too, and save entries of their own.
     */
    const failSecondEntryOfFailedRow = (
      fail: (trx: Knex.Transaction) => Promise<void>,
    ) => {
      const storage = app.get(LedgerEntriesStorageService, {
        strict: false,
      }) as any;
      const saveEntry = storage.saveEntry;
      let saved = 0;
      const saveExpenseEntry = jest.fn();
      const spy = jest
        .spyOn(storage, 'saveEntry')
        .mockImplementation(async (entry: any, trx: any) => {
          if (entry.transactionType !== 'Expense') return saveEntry(entry, trx);
          saveExpenseEntry();
          const amount = Number(entry.credit) || Number(entry.debit);
          if (amount === FAILED_AMOUNT && ++saved > 1) await fail(trx);
          return saveEntry(entry, trx);
        });
      return { saveExpenseEntry, restore: () => spy.mockRestore() };
    };

    const withTenantKnex = <T>(
      work: (knex: Knex) => Promise<T>,
    ): Promise<T> => {
      const cls = app.get(ClsService);
      const tenantKnex = app.get<() => Knex>(TENANCY_DB_CONNECTION);
      return cls.run(async () => {
        cls.set('organizationId', orgainzationId);
        await cls.resolveProxyProviders();
        return work(tenantKnex());
      });
    };

    /**
     * Makes a real deadlock that the given transaction loses: the server ends the
     * one that changed the fewest rows.
     */
    const forceDeadlock = (trx: Knex.Transaction): Promise<void> =>
      withTenantKnex(async (knex) => {
        await knex.raw('DROP TABLE IF EXISTS E2E_DEADLOCK');
        await knex.raw(
          'CREATE TABLE E2E_DEADLOCK (ID INT PRIMARY KEY, V INT) ENGINE=InnoDB',
        );
        await knex.raw(
          `INSERT INTO E2E_DEADLOCK VALUES ${Array.from({ length: 500 }, (_, i) => `(${i + 1}, 0)`).join(', ')}`,
        );
        const other = await knex.transaction();
        try {
          await other.raw('UPDATE E2E_DEADLOCK SET V = 1 WHERE ID > 1');
          await trx.raw('UPDATE E2E_DEADLOCK SET V = 2 WHERE ID = 1');
          const waiting = other
            .raw('UPDATE E2E_DEADLOCK SET V = 1 WHERE ID = 1')
            .then(() => {});
          await new Promise((resolve) => setTimeout(resolve, 200));
          const failed = await trx
            .raw('UPDATE E2E_DEADLOCK SET V = 2 WHERE ID = 2')
            .then(
              () => new Error('No deadlock'),
              (error) => error,
            );
          await waiting;
          expect(failed).toMatchObject({ errno: 1213 });
          throw failed;
        } finally {
          await other.rollback();
          await knex.raw('DROP TABLE E2E_DEADLOCK');
        }
      });

    /** The hooks that run once the ledger entries of an expense are committed. */
    const spyOnCommittedLedgers = () => {
      const committed = jest.fn();
      jest
        .spyOn(
          app.get(LedgerClickHouseSink, { strict: false }),
          'onLedgerCommitted',
        )
        .mockImplementation((ledger) => {
          const isExpense = ledger
            .getEntries()
            .some((entry) => entry.transactionType === 'Expense');
          if (isExpense) committed();
        });
      return committed;
    };

    const hooksSettled = () =>
      new Promise((resolve) => setTimeout(resolve, 300));

    /** The saved expenses of the file, its ledger rows and account balances. */
    const readState = (): Promise<{
      expenses: any[];
      ledger: any[];
      ledgerCount: number;
      balances: any[];
    }> => {
      const cls = app.get(ClsService);
      const tenantKnex = app.get<() => Knex>(TENANCY_DB_CONNECTION);
      return cls.run(async () => {
        cls.set('organizationId', orgainzationId);
        await cls.resolveProxyProviders();
        const knex = tenantKnex();
        const rows = async (sql: string, bindings: any[] = []) =>
          (await knex.raw(sql, bindings as any))[0];

        const expenses = await rows(
          'SELECT ID AS id, REFERENCE_NO AS ref FROM EXPENSES_TRANSACTIONS WHERE REFERENCE_NO IN (?, ?, ?) ORDER BY ID',
          refs,
        );
        const ids = expenses.map((expense) => expense.id);
        const ledger = ids.length
          ? await rows(
              `SELECT REFERENCE_ID AS id, SUM(DEBIT) AS debit, SUM(CREDIT) AS credit, COUNT(*) AS count FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = 'Expense' AND REFERENCE_ID IN (${ids.map(() => '?').join(', ')}) GROUP BY REFERENCE_ID ORDER BY REFERENCE_ID`,
              ids,
            )
          : [];
        // Counts the entries of every expense, so it also sees orphans.
        const [{ ledgerCount }] = await rows(
          "SELECT COUNT(*) AS ledgerCount FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = 'Expense'",
        );
        const balances = await rows(
          "SELECT NAME AS name, AMOUNT AS amount FROM ACCOUNTS WHERE NAME IN ('Petty Cash', 'Rent') ORDER BY NAME",
        );
        return {
          expenses,
          ledger: ledger.map((row) => ({
            id: row.id,
            debit: Number(row.debit),
            credit: Number(row.credit),
            count: Number(row.count),
          })),
          ledgerCount: Number(ledgerCount),
          balances: balances.map((row) => ({
            name: row.name,
            amount: Number(row.amount),
          })),
        };
      });
    };

    it('a row with a failed ledger write leaves nothing, the other rows save', async () => {
      const importId = await uploadExpenses();
      const before = await readState();
      const failing = failSecondEntryOfFailedRow(async () => {
        throw new Error(FAILURE);
      });
      const committed = spyOnCommittedLedgers();

      const res = await runImport(importId);

      expect(res.status).toBe(201);
      expect(failing.saveExpenseEntry).toHaveBeenCalledTimes(6);
      expect(res.body).toMatchObject({
        created_count: 2,
        skipped_count: 1,
        errors_count: 1,
        total_count: 3,
      });
      expect(res.body.errors).toHaveLength(1);
      expect(res.body.errors[0]).toMatchObject({ row_number: 2 });

      const after = await readState();
      expect(after.expenses.map((expense) => expense.ref)).toEqual([
        refs[0],
        refs[2],
      ]);
      expect(after.ledger).toEqual([
        { id: after.expenses[0].id, debit: 101, credit: 101, count: 2 },
        { id: after.expenses[1].id, debit: 103, credit: 103, count: 2 },
      ]);
      // No entry without a document, and only the saved rows move the balances.
      expect(after.ledgerCount - before.ledgerCount).toBe(4);
      expect(
        after.balances.map((row, i) => row.amount - before.balances[i].amount),
      ).toEqual([-204, 204]);

      await hooksSettled();
      expect(committed).toHaveBeenCalledTimes(2);
    });

    it('a lost transaction aborts the whole import', async () => {
      const importId = await uploadExpenses();
      const before = await readState();
      // A deadlock makes the server drop the whole transaction. The savepoint
      // of the row is gone too, so undoing the row fails with error 1305.
      const failing = failSecondEntryOfFailedRow(async (trx) => {
        await trx.raw('ROLLBACK');
        throw new Error(FAILURE);
      });
      const committed = spyOnCommittedLedgers();

      const res = await runImport(importId);

      expect(res.status).toBe(500);
      expect(await readState()).toEqual(before);
      expect(before.expenses).toEqual([]);
      // The third row is not tried: it would save outside of the transaction.
      expect(failing.saveExpenseEntry).toHaveBeenCalledTimes(4);
      await hooksSettled();
      expect(committed).not.toHaveBeenCalled();

      // Nothing marks the file as imported, so it can be imported again.
      failing.restore();
      const retry = await runImport(importId);
      expect(retry.status).toBe(201);
      expect(retry.body).toMatchObject({ created_count: 3, skipped_count: 0 });
      expect((await readState()).expenses).toHaveLength(3);
    });

    it.each<[string, (trx: Knex.Transaction) => Promise<void>]>([
      [
        'a lost connection',
        async (trx) => {
          const [[{ id }]] = await trx.raw('SELECT CONNECTION_ID() AS id');
          await withTenantKnex((knex) => knex.raw(`KILL CONNECTION ${id}`));
          await trx.raw('SELECT 1');
        },
      ],
      ['a deadlock', (trx) => forceDeadlock(trx)],
    ])('%s on one row aborts the whole import', async (_name, fail) => {
      const importId = await uploadExpenses();
      const before = await readState();
      const failing = failSecondEntryOfFailedRow(fail);
      const committed = spyOnCommittedLedgers();

      const res = await runImport(importId);

      expect(res.status).toBe(500);
      expect(failing.saveExpenseEntry).toHaveBeenCalledTimes(4);
      expect(await readState()).toEqual(before);
      await hooksSettled();
      expect(committed).not.toHaveBeenCalled();
    });

    it('a connection lost at the commit fails the import', async () => {
      const importId = await uploadExpenses();
      const before = await readState();
      const storage = app.get(LedgerEntriesStorageService, {
        strict: false,
      }) as any;
      let connectionId: number;
      const saveEntry = storage.saveEntry;
      jest
        .spyOn(storage, 'saveEntry')
        .mockImplementation(async (entry: any, trx: any) => {
          if (entry.transactionType === 'Expense') {
            [[{ id: connectionId }]] = await trx.raw(
              'SELECT CONNECTION_ID() AS id',
            );
          }
          return saveEntry(entry, trx);
        });
      const committed = spyOnCommittedLedgers();

      // The connection goes away right before the COMMIT is sent.
      const knex = await withTenantKnex(async (k) => k);
      const clientPrototype = Object.getPrototypeOf(knex.client);
      const send = clientPrototype._query;
      jest.spyOn(clientPrototype, '_query').mockImplementation(async function (
        this: any,
        ...args: any[]
      ) {
        const [, query] = args as any;
        if (connectionId && (query?.sql ?? query) === 'COMMIT;') {
          const id = connectionId;
          connectionId = undefined;
          await knex.raw(`KILL CONNECTION ${id}`);
        }
        return send.apply(this, args);
      });

      const res = await runImport(importId);

      expect(res.status).toBe(500);
      jest.restoreAllMocks();
      await hooksSettled();
      expect(await readState()).toEqual(before);
      expect(committed).not.toHaveBeenCalled();
    });

    it('a preview saves nothing and runs no after-commit hooks', async () => {
      const importId = await uploadExpenses();
      const before = await readState();
      const committed = spyOnCommittedLedgers();

      const preview = await request(app.getHttpServer())
        .get(`/import/${importId}/preview`)
        .set(authHeaders());

      expect(preview.status).toBe(200);
      expect(preview.body).toMatchObject({
        created_count: 3,
        skipped_count: 0,
        total_count: 3,
      });
      await hooksSettled();
      expect(committed).not.toHaveBeenCalled();
      expect(before.expenses).toEqual([]);
      expect(await readState()).toEqual(before);

      // The import itself does run them, once per saved row.
      await runImport(importId).expect(201);
      await hooksSettled();
      expect(committed).toHaveBeenCalledTimes(3);
    });
  });
});
