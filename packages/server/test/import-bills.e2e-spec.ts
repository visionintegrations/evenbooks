// Importing bills from a file. Bills are dated in 2012; no other spec posts there.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Knex } from 'knex';
import { faker } from '@faker-js/faker';
import { ClsService } from 'nestjs-cls';
import request = require('supertest');
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { app, orgainzationId } from './init-app-test';
import { authHeaders, cancelTransactionsLock } from './_utils/gl';

describe('Import bills and receipts (e2e)', () => {
  const staticDirname = global.__static_dirname;
  let uploadsDirname: string;
  const suffix = faker.string.alphanumeric(8);
  const vendorName = `Import Vendor ${suffix}`;
  const customerName = `Import Customer ${suffix}`;
  const itemName = `Import Item ${suffix}`;
  const nos = [`IB-${suffix}-1`, `IB-${suffix}-2`];

  beforeAll(async () => {
    uploadsDirname = mkdtempSync(join(tmpdir(), 'evenbooks-import-bills-'));
    mkdirSync(join(uploadsDirname, 'imports'));
    global.__static_dirname = uploadsDirname;
    await cancelTransactionsLock();
    await request(app.getHttpServer())
      .post('/vendors')
      .set(authHeaders())
      .send({ displayName: vendorName })
      .expect(201);
    await request(app.getHttpServer())
      .post('/customers')
      .set(authHeaders())
      .send({
        customerType: 'business',
        currencyCode: 'USD',
        displayName: customerName,
      })
      .expect(201);
    await request(app.getHttpServer())
      .post('/items')
      .set(authHeaders())
      .send({
        name: itemName,
        type: 'service',
        purchasable: true,
        sellable: true,
        costPrice: 10,
        sellPrice: 10,
        costAccountId: 1019,
        sellAccountId: 1026,
      })
      .expect(201);
  });

  afterAll(() => {
    global.__static_dirname = staticDirname;
    rmSync(uploadsDirname, { recursive: true, force: true });
  });

  const upload = async (resource: string, csv: string, mapping: any[]) => {
    const res = await request(app.getHttpServer())
      .post('/import/file')
      .set(authHeaders())
      .field('resource', resource)
      .attach('file', Buffer.from(csv), {
        filename: 'file.csv',
        contentType: 'text/csv',
      })
      .expect(200);
    const importId = res.body.import.import_id;
    await request(app.getHttpServer())
      .post(`/import/${importId}/mapping`)
      .set(authHeaders())
      .send({ mapping })
      .expect(200);
    return importId as string;
  };

  const withKnex = <T>(fn: (knex: Knex) => Promise<T>): Promise<T> => {
    const cls = app.get(ClsService);
    const tenantKnex = app.get<() => Knex>(TENANCY_DB_CONNECTION);
    return cls.run(async () => {
      cls.set('organizationId', orgainzationId);
      await cls.resolveProxyProviders();
      return fn(tenantKnex());
    });
  };

  it('imports 2 bills, one with 2 lines, with a balanced ledger', async () => {
    const csv = [
      'Bill No.,Date,Due Date,Vendor,Open,Item,Quantity,Rate,Line Description',
      `${nos[0]},2012-03-01,2012-04-01,${vendorName},T,${itemName},2,100,first line`,
      `${nos[0]},2012-03-01,2012-04-01,${vendorName},T,${itemName},1,50,second line`,
      `${nos[1]},2012-03-05,2012-04-05,${vendorName},T,${itemName},3,20,only line`,
    ].join('\n');
    const importId = await upload('Bill', csv, [
      { from: 'Bill No.', to: 'billNumber' },
      { from: 'Date', to: 'billDate', dateFormat: 'YYYY-MM-DD' },
      { from: 'Due Date', to: 'dueDate', dateFormat: 'YYYY-MM-DD' },
      { from: 'Vendor', to: 'vendorId' },
      { from: 'Open', to: 'open' },
      { group: 'entries', from: 'Item', to: 'itemId' },
      { group: 'entries', from: 'Quantity', to: 'quantity' },
      { group: 'entries', from: 'Rate', to: 'rate' },
      { group: 'entries', from: 'Line Description', to: 'description' },
    ]);

    const preview = await request(app.getHttpServer())
      .get(`/import/${importId}/preview`)
      .set(authHeaders());
    expect(preview.status).toBe(200);

    const res = await request(app.getHttpServer())
      .post(`/import/${importId}/import`)
      .set(authHeaders());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      created_count: 2,
      errors_count: 0,
      total_count: 2,
    });

    const state = await withKnex(async (knex) => {
      const rows = async (sql: string, b: any[] = []) =>
        (await knex.raw(sql, b as any))[0];
      const bills = await rows(
        'SELECT ID AS id, BILL_NUMBER AS no, AMOUNT AS amount FROM BILLS WHERE BILL_NUMBER IN (?, ?) ORDER BY BILL_NUMBER',
        nos,
      );
      const out: any[] = [];
      for (const bill of bills) {
        const [lines] = await rows(
          "SELECT COUNT(*) AS n, SUM(QUANTITY * RATE) AS total FROM ITEMS_ENTRIES WHERE REFERENCE_TYPE = 'Bill' AND REFERENCE_ID = ?",
          [bill.id],
        ).then((r) => r);
        const [ledger] = await rows(
          "SELECT SUM(DEBIT) AS debit, SUM(CREDIT) AS credit FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = 'Bill' AND REFERENCE_ID = ?",
          [bill.id],
        );
        const [ap] = await rows(
          "SELECT SUM(AT.CREDIT) - SUM(AT.DEBIT) AS payable FROM ACCOUNTS_TRANSACTIONS AT JOIN ACCOUNTS A ON A.ID = AT.ACCOUNT_ID WHERE AT.REFERENCE_TYPE = 'Bill' AND AT.REFERENCE_ID = ? AND A.ACCOUNT_TYPE = 'accounts-payable'",
          [bill.id],
        );
        out.push({
          no: bill.no,
          amount: Number(bill.amount),
          lines: Number(lines.n),
          lineTotal: Number(lines.total),
          debit: Number(ledger.debit),
          credit: Number(ledger.credit),
          payable: Number(ap.payable),
        });
      }
      return out;
    });

    expect(state).toEqual([
      {
        no: nos[0],
        amount: 250,
        lines: 2,
        lineTotal: 250,
        debit: 250,
        credit: 250,
        payable: 250,
      },
      {
        no: nos[1],
        amount: 60,
        lines: 1,
        lineTotal: 60,
        debit: 60,
        credit: 60,
        payable: 60,
      },
    ]);
  });

  it('imports a sale receipt with 2 lines and a balanced ledger', async () => {
    const no = `IR-${suffix}`;
    const csv = [
      'Receipt No.,Date,Customer,Deposit To,Closed,Item,Quantity,Rate',
      `${no},2012-05-01,${customerName},Petty Cash,T,${itemName},2,100`,
      `${no},2012-05-01,${customerName},Petty Cash,T,${itemName},1,50`,
    ].join('\n');
    const importId = await upload('SaleReceipt', csv, [
      { from: 'Receipt No.', to: 'receiptNumber' },
      { from: 'Date', to: 'receiptDate', dateFormat: 'YYYY-MM-DD' },
      { from: 'Customer', to: 'customerId' },
      { from: 'Deposit To', to: 'depositAccountId' },
      { from: 'Closed', to: 'closed' },
      { group: 'entries', from: 'Item', to: 'itemId' },
      { group: 'entries', from: 'Quantity', to: 'quantity' },
      { group: 'entries', from: 'Rate', to: 'rate' },
    ]);
    const res = await request(app.getHttpServer())
      .post(`/import/${importId}/import`)
      .set(authHeaders());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ created_count: 1, errors_count: 0 });

    const state = await withKnex(async (knex) => {
      const rows = async (sql: string, b: any[] = []) =>
        (await knex.raw(sql, b as any))[0];
      const [receipt] = await rows(
        'SELECT ID AS id, AMOUNT AS amount FROM SALES_RECEIPTS WHERE RECEIPT_NUMBER = ?',
        [no],
      );
      const [lines] = await rows(
        "SELECT COUNT(*) AS n FROM ITEMS_ENTRIES WHERE REFERENCE_TYPE = 'SaleReceipt' AND REFERENCE_ID = ?",
        [receipt.id],
      );
      const [ledger] = await rows(
        "SELECT SUM(DEBIT) AS debit, SUM(CREDIT) AS credit FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = 'SaleReceipt' AND REFERENCE_ID = ?",
        [receipt.id],
      );
      return {
        amount: Number(receipt.amount),
        lines: Number(lines.n),
        debit: Number(ledger.debit),
        credit: Number(ledger.credit),
      };
    });
    expect(state).toEqual({ amount: 250, lines: 2, debit: 250, credit: 250 });
  });
});
