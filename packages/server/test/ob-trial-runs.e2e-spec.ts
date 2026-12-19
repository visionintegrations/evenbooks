import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Knex } from 'knex';
import { faker } from '@faker-js/faker';
import { ClsService } from 'nestjs-cls';
import request = require('supertest');
import { LedgerClickHouseSink } from '@/modules/Analytics/services/LedgerClickHouseSink.service';
import { InventoryComputeCostService } from '@/modules/InventoryCost/commands/InventoryComputeCost.service';
import { LedgerEntriesStorageService } from '@/modules/Ledger/LedgerEntriesStorage.service';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { app, orgainzationId } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createVendor,
  getBaseCurrency,
} from './_utils/gl';

/**
 * Checking documents for a bulk delete, and previewing an import, do the real
 * work and roll it back. Neither may leave anything outside the transaction.
 */
describe('Trial runs of documents with stock items (e2e)', () => {
  const itemName = `Trial run stock ${faker.string.alphanumeric(12)}`;
  let customerId: number;
  let vendorId: number;
  let itemId: number;
  let schedule: jest.SpyInstance;
  let deletedFromAnalytics: jest.SpyInstance;

  const http = () => request(app.getHttpServer());
  const hooksSettled = () => new Promise((resolve) => setTimeout(resolve, 300));

  /** Runs a statement on the tenant database of the e2e company. */
  const query = (sql: string, bindings: any[] = []): Promise<any> => {
    const cls = app.get(ClsService);
    const tenantKnex = app.get<() => Knex>(TENANCY_DB_CONNECTION);
    return cls.run(async () => {
      cls.set('organizationId', orgainzationId);
      await cls.resolveProxyProviders();
      return (await tenantKnex().raw(sql, bindings))[0];
    });
  };

  beforeAll(async () => {
    await cancelTransactionsLock();
    const baseCurrency = await getBaseCurrency();
    customerId = await createCustomer(baseCurrency);
    vendorId = await createVendor(baseCurrency);
    const item = await http()
      .post('/items')
      .set(authHeaders())
      .send({
        name: itemName,
        type: 'inventory',
        sellable: true,
        purchasable: true,
        sellPrice: 20,
        costPrice: 10,
        sellAccountId: 1026,
        costAccountId: 1019,
        inventoryAccountId: 1007,
      })
      .expect(201);
    itemId = item.body.id;
  });

  beforeEach(() => {
    // No cost job is queued, so none runs in the background of these tests.
    schedule = jest
      .spyOn(
        app.get(InventoryComputeCostService, { strict: false }),
        'scheduleComputeItemCost',
      )
      .mockResolvedValue(undefined as any);
    deletedFromAnalytics = jest
      .spyOn(
        app.get(LedgerClickHouseSink, { strict: false }),
        'onLedgerDeleted',
      )
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('checking a bill for a bulk delete runs no after-commit work', async () => {
    const bill = await http()
      .post('/bills')
      .set(authHeaders())
      .send({
        vendorId,
        billDate: '2023-01-01',
        dueDate: '2023-02-01',
        billNumber: faker.string.alphanumeric(12),
        open: true,
        entries: [{ index: 1, itemId, quantity: 2, rate: 10 }],
        branchId: 1,
        warehouseId: 1,
      })
      .expect(201);
    const billId = bill.body.id;
    await hooksSettled();
    schedule.mockClear();
    deletedFromAnalytics.mockClear();
    const ledgerDeleted = jest.spyOn(
      app.get(LedgerEntriesStorageService, { strict: false }),
      'deleteEntries',
    );

    const check = await http()
      .post('/bills/validate-bulk-delete')
      .set(authHeaders())
      .send({ ids: [billId] })
      .expect(200);
    // An open bill is voided instead, but the check still tries to delete it.
    expect(check.body).toMatchObject({ non_deletable_ids: [billId] });
    expect(ledgerDeleted).toHaveBeenCalledTimes(1);
    await hooksSettled();
    expect(schedule).not.toHaveBeenCalled();
    expect(deletedFromAnalytics).not.toHaveBeenCalled();
    await http().get(`/bills/${billId}`).set(authHeaders()).expect(200);
  });

  describe('what a delete removes or logs elsewhere', () => {
    // Some of these routes answer 200, others 201.
    const validate = (path: string, id: number) =>
      http()
        .post(`/${path}/validate-bulk-delete`)
        .set(authHeaders())
        .send({ ids: [id] })
        .expect((res) => expect(res.ok).toBe(true));

    /** Adds a public link, as sharing the record does, and returns its id. */
    const addLink = async (
      resourceType: string,
      resourceId: number,
    ): Promise<string> => {
      const system = app.get<Knex>(SystemKnexConnection, { strict: false });
      const tenant = await system('tenants')
        .where({ organizationId: orgainzationId })
        .first();
      const linkId = faker.string.alphanumeric(40);
      await system('payment_links').insert({
        tenantId: tenant.id,
        resourceType,
        resourceId,
        linkId,
        publicity: 'public',
      });
      return linkId;
    };

    const linkExists = async (linkId: string): Promise<boolean> => {
      const system = app.get<Knex>(SystemKnexConnection, { strict: false });
      return !!(await system('payment_links').where({ linkId }).first());
    };

    it('keeps the share link of an invoice until it is really deleted', async () => {
      const invoice = await http()
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId,
          invoiceDate: '2023-01-01',
          dueDate: '2023-02-01',
          invoiceNo: faker.string.alphanumeric(12),
          delivered: false,
          entries: [{ index: 1, itemId, quantity: 1, rate: 10 }],
          branchId: 1,
          warehouseId: 1,
        })
        .expect(201);
      const id = invoice.body.id;
      const link = await addLink('SaleInvoice', id);

      const check = await validate('sale-invoices', id);
      expect(check.body).toMatchObject({ deletable_ids: [id] });
      await hooksSettled();
      expect(await linkExists(link)).toBe(true);

      await http()
        .delete(`/sale-invoices/${id}`)
        .set(authHeaders())
        .expect(200);
      await hooksSettled();
      expect(await linkExists(link)).toBe(false);
    });

    it('keeps the portal link of a customer until it is really deleted', async () => {
      const id = await createCustomer(await getBaseCurrency());
      const link = await addLink('ObCustomerPortal', id);

      const check = await validate('customers', id);
      expect(check.body).toMatchObject({ deletable_ids: [id] });
      await hooksSettled();
      expect(await linkExists(link)).toBe(true);

      await http().delete(`/customers/${id}`).set(authHeaders()).expect(200);
      await hooksSettled();
      expect(await linkExists(link)).toBe(false);
    });

    it('logs a deleted item category only when it is really deleted', async () => {
      const category = await http()
        .post('/item-categories')
        .set(authHeaders())
        .send({ name: `Trial run ${faker.string.alphanumeric(12)}` })
        .expect(201);
      const id = category.body.id;
      const logged = async () =>
        Number(
          (
            await query(
              "SELECT COUNT(*) AS count FROM AUDIT_LOGS WHERE SUBJECT = 'ItemCategory' AND ACTION = 'deleted' AND SUBJECT_ID = ?",
              [id],
            )
          )[0].count,
        );

      const check = await validate('item-categories', id);
      expect(check.body).toMatchObject({ deletable_ids: [id] });
      await hooksSettled();
      expect(await logged()).toBe(0);

      await http()
        .delete(`/item-categories/${id}`)
        .set(authHeaders())
        .expect(200);
      await hooksSettled();
      expect(await logged()).toBe(1);
    });
  });

  describe('import preview', () => {
    const staticDirname = global.__static_dirname;
    let uploadsDirname: string;

    // The uploaded files go to a folder that is removed after the tests.
    beforeAll(() => {
      uploadsDirname = mkdtempSync(join(tmpdir(), 'evenbooks-trial-run-'));
      mkdirSync(join(uploadsDirname, 'imports'));
      global.__static_dirname = uploadsDirname;
    });

    afterAll(() => {
      global.__static_dirname = staticDirname;
      rmSync(uploadsDirname, { recursive: true, force: true });
    });

    const costRunning = async (): Promise<string[]> =>
      (
        await query(
          "SELECT VALUE AS value FROM SETTINGS WHERE `KEY` = 'cost_compute_running'",
        )
      ).map((row) => String(row.value));

    it('does not leave the cost marked as being computed', async () => {
      const [customer] = await query(
        'SELECT DISPLAY_NAME AS name FROM CONTACTS WHERE ID = ?',
        [customerId],
      );
      const csv = [
        'Number,Date,Due Date,Customer,Delivered,Item,Rate,Quantity',
        `${faker.string.alphanumeric(12)},2023-01-01,2023-02-01,"${customer.name}",T,${itemName},10,2`,
      ].join('\n');
      const upload = await http()
        .post('/import/file')
        .set(authHeaders())
        .field('resource', 'SaleInvoice')
        .attach('file', Buffer.from(csv), {
          filename: 'invoices.csv',
          contentType: 'text/csv',
        })
        .expect(200);
      const importId = upload.body.import.import_id;
      await http()
        .post(`/import/${importId}/mapping`)
        .set(authHeaders())
        .send({
          mapping: [
            { from: 'Number', to: 'invoiceNo' },
            { from: 'Date', to: 'invoiceDate', dateFormat: 'YYYY-MM-DD' },
            { from: 'Due Date', to: 'dueDate', dateFormat: 'YYYY-MM-DD' },
            { from: 'Customer', to: 'customerId' },
            { from: 'Delivered', to: 'delivered' },
            { group: 'entries', from: 'Item', to: 'itemId' },
            { group: 'entries', from: 'Rate', to: 'rate' },
            { group: 'entries', from: 'Quantity', to: 'quantity' },
          ],
        })
        .expect(200);
      await query(
        "UPDATE SETTINGS SET VALUE = '0' WHERE `KEY` = 'cost_compute_running'",
      );
      const before = await costRunning();

      const preview = await http()
        .get(`/import/${importId}/preview`)
        .set(authHeaders())
        .expect(200);
      expect(preview.body).toMatchObject({ created_count: 1, errors_count: 0 });
      expect(schedule).not.toHaveBeenCalled();
      expect(await costRunning()).toEqual(before);

      // The import itself computes the cost of the item.
      await http()
        .post(`/import/${importId}/import`)
        .set(authHeaders())
        .expect(201);
      expect(schedule).toHaveBeenCalledWith(itemId, expect.anything());
      expect(await costRunning()).toEqual(['1']);
      await query(
        "UPDATE SETTINGS SET VALUE = '0' WHERE `KEY` = 'cost_compute_running'",
      );
    });
  });
});
