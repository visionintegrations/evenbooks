// Importing bills from a file. Bills are dated in 2012; no other spec posts there.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Knex } from 'knex';
import { faker } from '@faker-js/faker';
import { ClsService } from 'nestjs-cls';
import * as XLSX from 'xlsx';
import request = require('supertest');
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { app, orgainzationId } from './init-app-test';
import { authHeaders, cancelTransactionsLock } from './_utils/gl';

describe('Import bills and receipts (e2e)', () => {
  const staticDirname = global.__static_dirname;
  let uploadsDirname: string;
  let itemId: number;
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
    const item = await request(app.getHttpServer())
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
    itemId = item.body.id;
  });

  afterAll(() => {
    global.__static_dirname = staticDirname;
    rmSync(uploadsDirname, { recursive: true, force: true });
  });

  const upload = async (
    resource: string,
    csv: string | Buffer,
    mapping: any[],
    filename = 'file.csv',
  ) => {
    const res = await request(app.getHttpServer())
      .post('/import/file')
      .set(authHeaders())
      .field('resource', resource)
      .attach('file', Buffer.from(csv), {
        filename,
        contentType: filename.endsWith('.xlsx')
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'text/csv',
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

  // Matching of names, and grouping of rows into documents.
  const post = async (path: string, body: object) => {
    const res = await request(app.getHttpServer())
      .post(path)
      .set(authHeaders())
      .send(body);
    expect(res.status).toBe(201);
    return res.body;
  };
  const createVendor = (displayName: string) =>
    post('/vendors', { displayName });
  const createCustomer = (displayName: string) =>
    post('/customers', {
      customerType: 'business',
      currencyCode: 'USD',
      displayName,
    });

  const billMapping = [
    { from: 'Bill No.', to: 'billNumber' },
    { from: 'Date', to: 'billDate', dateFormat: 'YYYY-MM-DD' },
    { from: 'Due Date', to: 'dueDate', dateFormat: 'YYYY-MM-DD' },
    { from: 'Supplier', to: 'vendorId' },
    { from: 'Open', to: 'open' },
    { group: 'entries', from: 'Product', to: 'itemId' },
    { group: 'entries', from: 'Cost Acct', to: 'costAccountId' },
    { group: 'entries', from: 'Quantity', to: 'quantity' },
    { group: 'entries', from: 'Rate', to: 'rate' },
    { group: 'entries', from: 'Text', to: 'description' },
  ];
  const billsCsv = (rows: string[]) =>
    [
      'Bill No.,Date,Due Date,Supplier,Open,Product,Cost Acct,Quantity,Rate,Text',
      ...rows,
    ].join('\n');

  const receiptMapping = [
    { from: 'Receipt No.', to: 'receiptNumber' },
    { from: 'Date', to: 'receiptDate', dateFormat: 'YYYY-MM-DD' },
    { from: 'Customer', to: 'customerId' },
    { from: 'Deposit To', to: 'depositAccountId' },
    { from: 'Closed', to: 'closed' },
    { group: 'entries', from: 'Item', to: 'itemId' },
    { group: 'entries', from: 'Quantity', to: 'quantity' },
    { group: 'entries', from: 'Rate', to: 'rate' },
  ];
  const receiptsCsv = (rows: string[]) =>
    [
      'Receipt No.,Date,Customer,Deposit To,Closed,Item,Quantity,Rate',
      ...rows,
    ].join('\n');

  // The preview and the import have to tell the same.
  const previewAndImport = async (
    resource: string,
    csv: string | Buffer,
    mapping: any[],
    filename?: string,
  ) => {
    const importId = await upload(resource, csv, mapping, filename);
    const preview = await request(app.getHttpServer())
      .get(`/import/${importId}/preview`)
      .set(authHeaders())
      .expect(200);
    const res = await request(app.getHttpServer())
      .post(`/import/${importId}/import`)
      .set(authHeaders())
      .expect(201);
    expect(res.body).toEqual(preview.body);
    return {
      created: res.body.created_count as number,
      messages: res.body.errors.map((e: any) => e.error_message) as string[],
    };
  };

  const documents = (table: string, numberColumn: string, number: string) =>
    withKnex(async (knex) => {
      const [rows] = await knex.raw(
        `SELECT D.AMOUNT AS amount, C.DISPLAY_NAME AS name, C.CONTACT_SERVICE AS service
           FROM ${table} D
           JOIN CONTACTS C ON C.ID = D.${
             table === 'SALES_RECEIPTS' ? 'CUSTOMER_ID' : 'VENDOR_ID'
           }
          WHERE D.${numberColumn} = ? ORDER BY D.ID`,
        [number],
      );
      return rows.map((row: any) => ({ ...row, amount: Number(row.amount) }));
    });

  it('refuses names that match nothing, naming the column and the value', async () => {
    const id = faker.string.alphanumeric(8);
    const row = (no: string, vendor: string, item: string, account: string) =>
      `N${no}-${id},2012-06-01,2012-07-01,${vendor},T,${item},${account},1,10,text`;
    const { created, messages } = await previewAndImport(
      'Bill',
      billsCsv([
        row('1', vendorName, 'No Such Item', ''),
        row('2', vendorName, itemName, 'No Such Account'),
        row('3', 'No Such Vendor', itemName, ''),
        // Case and spaces around the name do not matter; blanks are allowed.
        row('4', ` ${vendorName.toUpperCase()} `, ` ${itemName} `, ''),
      ]),
      billMapping,
    );
    expect(messages).toEqual([
      'Column "Product": nothing matches "No Such Item".',
      'Column "Cost Acct": nothing matches "No Such Account".',
      'Column "Supplier": nothing matches "No Such Vendor".',
    ]);
    expect(created).toBe(1);
    expect(await documents('BILLS', 'BILL_NUMBER', `N2-${id}`)).toEqual([]);
    expect(await documents('BILLS', 'BILL_NUMBER', `N4-${id}`)).toEqual([
      { amount: 10, name: vendorName, service: 'vendor' },
    ]);
  });

  it('refuses a name that matches more than one record', async () => {
    const id = faker.string.alphanumeric(8);
    const item = {
      type: 'service',
      purchasable: true,
      sellable: true,
      costPrice: 10,
      sellPrice: 10,
      costAccountId: 1019,
      sellAccountId: 1026,
    };
    await post('/items', { ...item, name: `Twin ${id}` });
    await post('/items', { ...item, name: `Other ${id}`, code: `Twin ${id}` });

    const { created, messages } = await previewAndImport(
      'Bill',
      billsCsv([
        `T-${id},2012-06-01,2012-07-01,${vendorName},T,Twin ${id},,1,10,text`,
      ]),
      billMapping,
    );
    expect(created).toBe(0);
    expect(messages).toEqual([
      `Column "Product": "Twin ${id}" matches more than one record.`,
    ]);
  });

  it('matches vendors for bills and customers for receipts', async () => {
    const id = faker.string.alphanumeric(8);
    const [a, b] = [`Same A ${id}`, `Same B ${id}`];
    await createCustomer(a);
    await createVendor(a);
    await createVendor(b);
    await createCustomer(b);

    const bill = await previewAndImport(
      'Bill',
      billsCsv([`S-${id},2012-06-01,2012-07-01,${a},T,${itemName},,1,10,text`]),
      billMapping,
    );
    expect(bill).toEqual({ created: 1, messages: [] });
    expect(await documents('BILLS', 'BILL_NUMBER', `S-${id}`)).toEqual([
      { amount: 10, name: a, service: 'vendor' },
    ]);

    const receipt = await previewAndImport(
      'SaleReceipt',
      receiptsCsv([`S-${id},2012-06-01,${b},Petty Cash,T,${itemName},1,10`]),
      receiptMapping,
    );
    expect(receipt).toEqual({ created: 1, messages: [] });
    expect(
      await documents('SALES_RECEIPTS', 'RECEIPT_NUMBER', `S-${id}`),
    ).toEqual([{ amount: 10, name: b, service: 'customer' }]);
  });

  it('never merges rows of different vendors or customers', async () => {
    const id = faker.string.alphanumeric(8);
    const [v2, c2] = [`Second Vendor ${id}`, `Second Customer ${id}`];
    await createVendor(v2);
    await createCustomer(c2);

    // Two vendors may use the same bill number: two bills. The bill whose second
    // line leaves the header cells blank still gets both lines.
    const bills = await previewAndImport(
      'Bill',
      billsCsv([
        `M-${id},2012-06-01,2012-07-01,${vendorName},T,${itemName},,1,10,text`,
        `M-${id},2012-06-01,2012-07-01,${v2},T,${itemName},,1,20,text`,
        `K-${id},2012-06-01,2012-07-01,${v2},T,${itemName},,1,10,text`,
        `K-${id},,,,,${itemName},,1,5,text`,
      ]),
      billMapping,
    );
    const clash = (column: string, no: string, party: string) =>
      `Column "${column}": "${no}" is used for more than one ${party} in this file.`;
    expect(bills).toEqual({ created: 3, messages: [] });
    expect(await documents('BILLS', 'BILL_NUMBER', `M-${id}`)).toEqual([
      { amount: 10, name: vendorName, service: 'vendor' },
      { amount: 20, name: v2, service: 'vendor' },
    ]);
    expect(await documents('BILLS', 'BILL_NUMBER', `K-${id}`)).toEqual([
      { amount: 15, name: v2, service: 'vendor' },
    ]);
    // The same vendor can not use the number again.
    const again = await previewAndImport(
      'Bill',
      billsCsv([
        `M-${id},2012-06-01,2012-07-01,${v2},T,${itemName},,1,20,text`,
      ]),
      billMapping,
    );
    expect(again).toEqual({
      created: 0,
      messages: ['The bill number is not unique.'],
    });

    const receipts = await previewAndImport(
      'SaleReceipt',
      receiptsCsv([
        `M-${id},2012-06-01,${customerName},Petty Cash,T,${itemName},1,10`,
        `M-${id},2012-06-01,${c2},Petty Cash,T,${itemName},1,20`,
      ]),
      receiptMapping,
    );
    expect(receipts).toEqual({
      created: 0,
      messages: Array(2).fill(clash('Receipt No.', `M-${id}`, 'customer')),
    });

    // Vendor credit numbers are not unique in the books: two credits.
    const credits = await previewAndImport(
      'VendorCredit',
      [
        'No.,Date,Vendor,Open,Item,Quantity,Rate',
        `M-${id},2012-06-01,${vendorName},T,${itemName},1,10`,
        `M-${id},2012-06-01,${v2},T,${itemName},1,20`,
      ].join('\n'),
      [
        { from: 'No.', to: 'vendorCreditNumber' },
        { from: 'Date', to: 'vendorCreditDate', dateFormat: 'YYYY-MM-DD' },
        { from: 'Vendor', to: 'vendorId' },
        { from: 'Open', to: 'open' },
        { group: 'entries', from: 'Item', to: 'itemId' },
        { group: 'entries', from: 'Quantity', to: 'quantity' },
        { group: 'entries', from: 'Rate', to: 'rate' },
      ],
    );
    expect(credits).toEqual({ created: 2, messages: [] });
    expect(
      await documents('VENDOR_CREDITS', 'VENDOR_CREDIT_NUMBER', `M-${id}`),
    ).toEqual([
      { amount: 10, name: vendorName, service: 'vendor' },
      { amount: 20, name: v2, service: 'vendor' },
    ]);
  });

  it('keeps bill numbers unique per vendor on create and edit', async () => {
    const id = faker.string.alphanumeric(8);
    const v1 = await createVendor(`Number A ${id}`);
    const v2 = await createVendor(`Number B ${id}`);
    const body = (vendorId: number, billNumber?: string) => ({
      vendorId,
      billNumber,
      billDate: '2012-06-01',
      dueDate: '2012-07-01',
      entries: [{ index: 1, itemId, quantity: 1, rate: 10 }],
    });
    const send = (method: 'post' | 'put', path: string, data: object) =>
      request(app.getHttpServer())[method](path).set(authHeaders()).send(data);

    const first = await post('/bills', body(v1.id, `U1-${id}`));
    const second = await post('/bills', body(v2.id, `U1-${id}`));
    const refused = [
      await send('post', '/bills', body(v1.id, `U1-${id}`)),
      // The edit moves the bill to the vendor that already has the number.
      await send('put', `/bills/${second.id}`, body(v1.id, `U1-${id}`)),
      await send('put', `/bills/${second.id}`, body(v1.id)),
    ];
    refused.forEach((res) => {
      expect(res.status).toBe(400);
      expect(res.body.errors[0].type).toBe('BILL_NUMBER_EXISTS');
    });
    await send('put', `/bills/${first.id}`, body(v1.id, `U1-${id}`)).expect(
      200,
    );
  });

  it('creates accounts under parents of the same file, in any order', async () => {
    const id = faker.string.alphanumeric(8);
    const mapping = [
      { from: 'Name', to: 'name' },
      { from: 'Code', to: 'code' },
      { from: 'Kind', to: 'accountType' },
      { from: 'Parent', to: 'parentAccountId' },
    ];
    const row = (name: string, parent: string, kind = 'Expense') =>
      `${name} ${id},,${kind},${parent && `${parent} ${id}`}`;
    const existing = await post('/accounts', {
      name: `Known ${id}`,
      accountType: 'expense',
    });
    expect(existing.id).toBeDefined();

    const { created, messages } = await previewAndImport(
      'Account',
      [
        'Name,Code,Kind,Parent',
        row('Grandchild', 'child'),
        row('Child', 'Top'),
        row('Top', ''),
        row('Under known', 'Known'),
        row('Orphan', 'Missing'),
        row('Cycle A', 'Cycle B'),
        row('Cycle B', 'Cycle A'),
        row('Self', 'Self'),
        row('Under a failed row', 'Orphan'),
      ].join('\n'),
      mapping,
    );
    expect(messages).toEqual([
      `Column "Parent": nothing matches "Missing ${id}".`,
      `Column "Parent": "Cycle B ${id}" is, through its own parents, a child of this row.`,
      `Column "Parent": "Cycle A ${id}" is, through its own parents, a child of this row.`,
      `Column "Parent": "Self ${id}" is, through its own parents, a child of this row.`,
      `Column "Parent": "Orphan ${id}" (row 5) was not imported.`,
    ]);
    expect(created).toBe(4);

    const tree = await withKnex(async (knex) => {
      const [rows] = await knex.raw(
        `SELECT A.NAME AS name, P.NAME AS parent FROM ACCOUNTS A
           LEFT JOIN ACCOUNTS P ON P.ID = A.PARENT_ACCOUNT_ID
          WHERE A.NAME LIKE ? ORDER BY A.NAME`,
        [`% ${id}`],
      );
      return rows.map((r: any) => [r.name, r.parent]);
    });
    expect(tree).toEqual([
      [`Child ${id}`, `Top ${id}`],
      [`Grandchild ${id}`, `Child ${id}`],
      [`Known ${id}`, null],
      [`Top ${id}`, null],
      [`Under known ${id}`, `Known ${id}`],
    ]);
  });

  it('matches a paid bill or invoice within the vendor or customer', async () => {
    const id = faker.string.alphanumeric(8);
    const [v1, v2] = [`Pay A ${id}`, `Pay B ${id}`];
    await createVendor(v1);
    await createVendor(v2);
    const bills = await previewAndImport(
      'Bill',
      billsCsv([
        `P-${id},2012-06-01,2012-07-01,${v1},T,${itemName},,1,10,text`,
        `P-${id},2012-06-01,2012-07-01,${v2},T,${itemName},,1,20,text`,
        `Q-${id},2012-06-01,2012-07-01,${v2},T,${itemName},,1,30,text`,
        `R-${id},2012-06-01,2012-07-01,${v1},T,${itemName},,1,40,text`,
      ]),
      billMapping,
    );
    expect(bills).toEqual({ created: 4, messages: [] });

    const payments = await previewAndImport(
      'BillPayment',
      [
        'Bill,Amount,No.,Date,Vendor,Account',
        `P-${id},20,BP1-${id},2012-06-02,${v2},Petty Cash`,
        // The second line of a payment may leave the header cells blank.
        `Q-${id},30,BP1-${id},,,`,
        `R-${id},40,BP2-${id},2012-06-02,${v2},Petty Cash`,
      ].join('\n'),
      [
        { group: 'entries', from: 'Bill', to: 'billId' },
        { group: 'entries', from: 'Amount', to: 'paymentAmount' },
        { from: 'No.', to: 'paymentNumber' },
        { from: 'Date', to: 'payment_date', dateFormat: 'YYYY-MM-DD' },
        { from: 'Vendor', to: 'vendorId' },
        { from: 'Account', to: 'paymentAccountId' },
      ],
    );
    expect(payments).toEqual({
      created: 1,
      messages: [`Column "Bill": nothing matches "R-${id}" for this vendor.`],
    });
    const paid = await withKnex(async (knex) => {
      const [rows] = await knex.raw(
        'SELECT AMOUNT AS amount, PAYMENT_AMOUNT AS paid FROM BILLS WHERE BILL_NUMBER LIKE ? ORDER BY ID',
        [`%-${id}`],
      );
      return rows.map((r: any) => [Number(r.amount), Number(r.paid)]);
    });
    expect(paid).toEqual([
      [10, 0],
      [20, 20],
      [30, 30],
      [40, 0],
    ]);

    // Invoice numbers are unique in the books, so another customer's invoice
    // matches nothing.
    const customer = await createCustomer(`Payer ${id}`);
    const [other] = await withKnex(async (knex) => {
      const [rows] = await knex.raw(
        'SELECT ID AS id FROM CONTACTS WHERE DISPLAY_NAME = ?',
        [customerName],
      );
      return rows;
    });
    const invoice = (no: string, customerId: number) =>
      post('/sale-invoices', {
        customerId,
        invoiceDate: '2012-06-01',
        dueDate: '2012-07-01',
        invoiceNo: no,
        delivered: true,
        entries: [{ index: 1, itemId, quantity: 1, rate: 10 }],
      });
    await invoice(`I1-${id}`, customer.id);
    await invoice(`I2-${id}`, other.id);
    const received = await previewAndImport(
      'PaymentReceived',
      [
        'Invoice,Amount,No.,Date,Customer,Account',
        `I1-${id},10,PR1-${id},2012-06-02,Payer ${id},Petty Cash`,
        `I2-${id},10,PR2-${id},2012-06-02,Payer ${id},Petty Cash`,
      ].join('\n'),
      [
        { group: 'entries', from: 'Invoice', to: 'invoiceId' },
        { group: 'entries', from: 'Amount', to: 'paymentAmount' },
        { from: 'No.', to: 'paymentReceiveNo' },
        { from: 'Date', to: 'paymentDate', dateFormat: 'YYYY-MM-DD' },
        { from: 'Customer', to: 'customerId' },
        { from: 'Account', to: 'depositAccountId' },
      ],
    );
    expect(received).toEqual({
      created: 1,
      messages: [
        `Column "Invoice": nothing matches "I2-${id}" for this customer.`,
      ],
    });
  });

  it('refuses unknown yes/no values and unknown choices', async () => {
    const id = faker.string.alphanumeric(8);
    const bill = (no: string, open: string) =>
      `B${no}-${id},2012-06-01,2012-07-01,${vendorName},${open},${itemName},,1,10,text`;
    const bills = await previewAndImport(
      'Bill',
      billsCsv([
        bill('1', 'YES'),
        bill('2', 'n'),
        bill('3', '1'),
        bill('4', ''),
        bill('5', 'Delivered'),
      ]),
      billMapping,
    );
    expect(bills).toEqual({
      created: 4,
      messages: ['Column "Open": "Delivered" is not yes or no.'],
    });

    const accounts = await previewAndImport(
      'Account',
      [
        'Name,Kind',
        `Known kind ${id},EXPENSE`,
        `Unknown kind ${id},Spaceship`,
      ].join('\n'),
      [
        { from: 'Name', to: 'name' },
        { from: 'Kind', to: 'accountType' },
      ],
    );
    expect(accounts).toEqual({
      created: 1,
      messages: ['Column "Kind": "Spaceship" is not one of the choices.'],
    });
  });

  it('matches a vendor by exact spelling, then by case, and refuses an accent-only match', async () => {
    const id = faker.string.alphanumeric(8);
    await createVendor(`Muller ${id}`);
    const row = (no: string, vendor: string) =>
      `M${no}-${id},2012-06-01,2012-07-01,${vendor},T,${itemName},,1,10,text`;

    const first = await previewAndImport(
      'Bill',
      billsCsv([row('1', `Müller ${id}`), row('2', `MULLER ${id}`)]),
      billMapping,
    );
    // The database collation equates u and ü; the import does not.
    expect(first.messages).toEqual([
      `Column "Supplier": nothing matches "Müller ${id}".`,
    ]);
    expect(first.created).toBe(1);
    expect(await documents('BILLS', 'BILL_NUMBER', `M1-${id}`)).toEqual([]);
    expect(await documents('BILLS', 'BILL_NUMBER', `M2-${id}`)).toEqual([
      { amount: 10, name: `Muller ${id}`, service: 'vendor' },
    ]);

    // With both spellings on file, each name finds its own vendor.
    await createVendor(`Müller ${id}`);
    const second = await previewAndImport(
      'Bill',
      billsCsv([row('3', `Müller ${id}`), row('4', `Muller ${id}`)]),
      billMapping,
    );
    expect(second.messages).toEqual([]);
    expect((await documents('BILLS', 'BILL_NUMBER', `M3-${id}`))[0].name).toBe(
      `Müller ${id}`,
    );
    expect((await documents('BILLS', 'BILL_NUMBER', `M4-${id}`))[0].name).toBe(
      `Muller ${id}`,
    );
  });

  it('accepts a numeric bill number beside the same vendor\'s "1001-A"', async () => {
    const id = faker.string.numeric(6);
    const vendor = await createVendor(`Numeric ${id}`);
    await post('/bills', {
      vendorId: vendor.id,
      billNumber: `${id}-A`,
      billDate: '2012-06-01',
      dueDate: '2012-07-01',
      entries: [{ index: 1, itemId, quantity: 1, rate: 10 }],
    });
    // An Excel numeric cell reaches the import as a number, a CSV cell as text.
    const sheet = XLSX.utils.aoa_to_sheet([
      [
        'Bill No.',
        'Date',
        'Due Date',
        'Supplier',
        'Open',
        'Product',
        'Cost Acct',
        'Quantity',
        'Rate',
        'Text',
      ],
      [
        Number(id),
        '2012-06-01',
        '2012-07-01',
        `Numeric ${id}`,
        'T',
        itemName,
        '',
        1,
        10,
        'text',
      ],
    ]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Sheet1');
    const { created, messages } = await previewAndImport(
      'Bill',
      XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }),
      billMapping,
      'file.xlsx',
    );
    expect(messages).toEqual([]);
    expect(created).toBe(1);
    expect(await documents('BILLS', 'BILL_NUMBER', id)).toHaveLength(1);
  });

  it('tells how many documents will be drafts, also when the cell is blank', async () => {
    const id = faker.string.alphanumeric(8);
    const row = (no: string, open: string) =>
      `D${no}-${id},2012-06-01,2012-07-01,${vendorName},${open},${itemName},,1,10,text`;
    const importId = await upload(
      'Bill',
      billsCsv([row('1', 'T'), row('2', ''), row('2', ''), row('3', 'F')]),
      billMapping,
    );
    const preview = await request(app.getHttpServer())
      .get(`/import/${importId}/preview`)
      .set(authHeaders())
      .expect(200);
    // Three bills, one of them with two lines: two are drafts.
    expect(preview.body.created_count).toBe(3);
    expect(preview.body.draft_count).toBe(2);
    expect(preview.body.draft_notice).toContain('2 of 3 bills');
  });
});
