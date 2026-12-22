import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createVendor,
  enableMultiCurrency,
  getBaseCurrency,
} from './_utils/gl';
import {
  AccountsByCode,
  accountTotalsMap,
  createManualJournal,
  fetchAccountsByCode,
  fetchBalanceSheet,
} from './_utils/balance-sheet';

// The aging summaries list every open item of the A/R and A/P accounts: credits and journal lines
// too, so their total is the accrual balance sheet balance.
describe('Aging summaries include credits and journal lines (e2e)', () => {
  const asDate = '2021-06-30';
  const bankAccountId = 1000;
  const uuid = () => faker.string.uuid();
  let accounts: AccountsByCode;
  let currency: string;
  let itemId: number;
  let branchId: number;

  const post = async (path: string, payload: any) => {
    const res = await request(app.getHttpServer())
      .post(path)
      .set(authHeaders())
      .send(payload);
    if (res.status >= 300) {
      throw new Error(`${path} ${res.status}: ${JSON.stringify(res.body)}`);
    }
    return res.body.data ?? res.body;
  };
  const lines = (rate: number) => [{ index: 1, itemId, quantity: 1, rate }];

  const invoice = async (
    customerId: number,
    rate: number,
    date: string,
    extra: any = {},
  ): Promise<number> =>
    (
      await post('/sale-invoices', {
        customerId,
        invoiceDate: date,
        dueDate: date,
        invoiceNo: uuid(),
        delivered: true,
        branchId,
        warehouseId: 1,
        entries: lines(rate),
        ...extra,
      })
    ).id;

  const pay = async (
    customerId: number,
    amount: number,
    date: string,
    entries: Array<{ invoiceId: number; paymentAmount: number }> = [],
    extra: any = {},
  ): Promise<number> =>
    (
      await post('/payments-received', {
        customerId,
        paymentDate: date,
        amount,
        depositAccountId: bankAccountId,
        paymentReceiveNo: uuid(),
        branchId,
        entries: entries.map((e, i) => ({ index: i + 1, ...e })),
        ...extra,
      })
    ).id;

  const creditNote = async (
    customerId: number,
    rate: number,
    date: string,
    extra: any = {},
  ): Promise<number> =>
    (
      await post('/credit-notes', {
        customerId,
        creditNoteDate: date,
        creditNoteNumber: uuid(),
        open: true,
        branchId,
        warehouseId: 1,
        entries: lines(rate),
        ...extra,
      })
    ).id;

  const bill = async (
    vendorId: number,
    rate: number,
    date: string,
    extra: any = {},
  ): Promise<number> =>
    (
      await post('/bills', {
        vendorId,
        billDate: date,
        dueDate: date,
        billNumber: uuid(),
        open: true,
        exchangeRate: 1,
        branchId,
        warehouseId: 1,
        entries: lines(rate),
        ...extra,
      })
    ).id;

  const vendorCredit = async (
    vendorId: number,
    rate: number,
    date: string,
    extra: any = {},
  ): Promise<number> =>
    (
      await post('/vendor-credits', {
        vendorId,
        vendorCreditDate: date,
        vendorCreditNumber: uuid(),
        open: true,
        exchangeRate: 1,
        branchId,
        warehouseId: 1,
        entries: lines(rate),
        ...extra,
      })
    ).id;

  const aging = async (side: 'ar' | 'ap', query: any = {}) => {
    const path = side === 'ar' ? 'receivable' : 'payable';
    const res = await request(app.getHttpServer())
      .get(`/reports/${path}-aging-summary`)
      .query({ asDate, ...query })
      .set(authHeaders())
      .expect(200);
    const row = (r: any) => ({
      name: r.customer_name ?? r.vendor_name,
      columns: [
        r.current.amount,
        ...r.aging.map((p: any) => p.total.amount),
      ] as number[],
      total: r.total.amount as number,
    });
    return {
      rows: (res.body.data.customers ?? res.body.data.vendors).map(
        row,
      ) as any[],
      total: row(res.body.data.total),
    };
  };

  /** The one row of a contact: [current, 0-30, 31-60, 61 and over]. */
  const contactRow = async (side: 'ar' | 'ap', id: number, query: any = {}) => {
    const key = side === 'ar' ? 'customersIds[]' : 'vendorsIds[]';
    const { rows, total } = await aging(side, { [key]: id, ...query });
    expect(rows).toHaveLength(1);
    expect(total.total).toBeCloseTo(rows[0].total, 2);
    return rows[0];
  };

  const ledger = async (side: 'ar' | 'ap', date = asDate) => {
    const { data } = await fetchBalanceSheet({
      fromDate: '2021-01-01',
      toDate: date,
      basis: 'accrual',
    } as any);
    const totals = accountTotalsMap(data);
    // Read again each time: the first foreign document adds an A/R or A/P account in its currency.
    const { body } = await request(app.getHttpServer())
      .get('/accounts')
      .query({ structure: 'flat' })
      .set(authHeaders())
      .expect(200);
    const type = side === 'ar' ? 'accounts-receivable' : 'accounts-payable';
    return (body.accounts ?? body.data)
      .filter((a: any) => a.account_type === type)
      .reduce((sum: number, a: any) => sum + (totals[a.id] ?? 0), 0);
  };

  const expectTiesToLedger = async (date = asDate) => {
    for (const side of ['ar', 'ap'] as const) {
      const { rows, total } = await aging(side, { asDate: date });
      expect(total.total).toBeCloseTo(await ledger(side, date), 2);
      expect(rows.reduce((s, r) => s + r.total, 0)).toBeCloseTo(total.total, 2);
      expect(total.columns.reduce((s, c) => s + c, 0)).toBeCloseTo(
        total.total,
        2,
      );
    }
  };

  const codeOf = (type: string) =>
    Object.keys(accounts).find((c) => accounts[c].accountType === type);

  beforeAll(async () => {
    await cancelTransactionsLock();
    currency = await getBaseCurrency();
    itemId = await createServiceItem();
    accounts = await fetchAccountsByCode();
    branchId = (await post('/branches', { name: uuid(), code: uuid() })).id;
  });

  afterEach(() => expectTiesToLedger());

  it('shows the unapplied part of a payment at the payment date', async () => {
    const customer = await createCustomer(currency);
    const inv = await invoice(customer, 100, '2021-03-01');
    await pay(customer, 160, '2021-05-20', [
      { invoiceId: inv, paymentAmount: 60 },
    ]);
    // Dated after the report: neither the payment nor its credit counts.
    await pay(customer, 25, '2021-07-10');

    expect((await contactRow('ar', customer)).columns).toEqual([
      0, 0, -100, 40,
    ]);
  });

  it('shows a customer with only a credit as a negative row', async () => {
    const customer = await createCustomer(currency);
    await pay(customer, 75, asDate);

    const row = await contactRow('ar', customer);
    expect(row.columns).toEqual([-75, 0, 0, 0]);
    expect(row.total).toBe(-75);
  });

  it('keeps a customer whose open invoice and credit cancel out', async () => {
    const customer = await createCustomer(currency);
    await invoice(customer, 50, '2021-03-01');
    await pay(customer, 50, '2021-06-20');

    const { name } = await contactRow('ar', customer);
    const { rows } = await aging('ar', { noneZero: true });
    expect(rows.find((r) => r.name === name)?.columns).toEqual([0, -50, 0, 50]);
  });

  it('counts journal lines on A/R and A/P under their contact', async () => {
    const customer = await createCustomer(currency);
    const vendor = await createVendor(currency);
    const bank = codeOf('bank');
    await createManualJournal(accounts, {
      date: '2021-06-10',
      entries: [
        { code: bank, debit: 45 },
        {
          code: codeOf('accounts-receivable'),
          credit: 45,
          contactId: customer,
        },
      ],
    });
    await bill(vendor, 300, '2021-04-15');
    await createManualJournal(accounts, {
      date: '2021-05-15',
      entries: [
        { code: codeOf('accounts-payable'), debit: 120, contactId: vendor },
        { code: bank, credit: 120 },
      ],
    });
    // A cash basis journal is not in the accrual ledger.
    await createManualJournal(accounts, {
      date: '2021-05-15',
      basis: 'cash',
      entries: [
        { code: codeOf('accounts-payable'), debit: 7, contactId: vendor },
        { code: bank, credit: 7 },
      ],
    });

    expect((await contactRow('ar', customer)).columns).toEqual([0, -45, 0, 0]);
    expect((await contactRow('ap', vendor)).columns).toEqual([0, 0, -120, 300]);
  });

  it('shows the open part of credit notes and vendor credits, after use and refund', async () => {
    const customer = await createCustomer(currency);
    const vendor = await createVendor(currency);
    const inv = await invoice(customer, 200, '2021-05-01');
    const note = await creditNote(customer, 90, '2021-06-05');
    await post(`/credit-notes/${note}/apply-invoices`, {
      entries: [{ invoiceId: inv, amount: 30 }],
    });
    const refund = (date: string, amount: number) =>
      post(`/credit-notes/${note}/refunds`, {
        fromAccountId: bankAccountId,
        amount,
        date,
        referenceNo: uuid(),
      });
    await refund('2021-06-20', 20);
    await refund('2021-07-20', 10);

    const open = await bill(vendor, 80, '2021-05-01');
    const credit = await vendorCredit(vendor, 50, '2021-06-05');
    await post(`/vendor-credits/${credit}/apply-to-bills`, {
      entries: [{ billId: open, amount: 15 }],
    });

    expect((await contactRow('ar', customer)).columns).toEqual([
      0, -40, 170, 0,
    ]);
    expect((await contactRow('ap', vendor)).columns).toEqual([0, -35, 65, 0]);
    await expectTiesToLedger('2021-07-31');
  });

  it('drops the credit of a voided payment', async () => {
    const customer = await createCustomer(currency);
    const inv = await invoice(customer, 40, '2021-06-01');
    const id = await pay(customer, 55, '2021-06-10', [
      { invoiceId: inv, paymentAmount: 40 },
    ]);
    expect((await contactRow('ar', customer)).columns).toEqual([0, -15, 0, 0]);
    await post(`/payments-received/${id}/void`, { reason: 'Test' });
    expect((await contactRow('ar', customer)).columns).toEqual([0, 40, 0, 0]);
  });

  it('counts the opening balances of customers and vendors', async () => {
    const opening = {
      currencyCode: currency,
      openingBalance: 65,
      openingBalanceAt: '2021-06-12',
      openingBalanceExchangeRate: 1,
      openingBalanceBranchId: branchId,
    };
    const { id: customer } = await post('/customers', {
      ...opening,
      customerType: 'business',
      displayName: `Opening ${uuid()}`,
    });
    const { id: vendor } = await post('/vendors', {
      ...opening,
      displayName: `Opening ${uuid()}`,
    });
    expect((await contactRow('ar', customer)).columns).toEqual([0, 65, 0, 0]);
    expect((await contactRow('ap', vendor)).columns).toEqual([0, 65, 0, 0]);
  });

  it('settles foreign currency payments at the home amounts of the ledger', async () => {
    await enableMultiCurrency();
    const customer = await createCustomer('EUR');
    const vendor = await createVendor('EUR');
    const inv = await invoice(customer, 100, '2021-05-10', {
      exchangeRate: 1.1,
    });
    await pay(
      customer,
      80,
      '2021-06-10',
      [{ invoiceId: inv, paymentAmount: 60 }],
      { exchangeRate: 1.2 },
    );
    const open = await bill(vendor, 100, '2021-05-10', { exchangeRate: 1.1 });
    await post('/bill-payments', {
      vendorId: vendor,
      paymentAccountId: bankAccountId,
      paymentDate: '2021-06-10',
      paymentNumber: uuid(),
      exchangeRate: 1.2,
      branchId,
      entries: [{ index: 1, billId: open, paymentAmount: 40 }],
    });

    // Invoice 40 left at 1.10; 20 of the payment is unapplied at 1.20.
    const ar = await contactRow('ar', customer);
    expect(ar.columns[2]).toBeCloseTo(44, 2);
    expect(ar.columns[1]).toBeCloseTo(-24, 2);
    const ap = await contactRow('ap', vendor);
    expect(ap.columns[2]).toBeCloseTo(66, 2);
    expect(ap.total).toBeCloseTo(66, 2);
  });

  it('nets the exchange differences of documents settled by a credit and a payment', async () => {
    await enableMultiCurrency();
    const customer = await createCustomer('EUR');
    const vendor = await createVendor('EUR');
    const inv = await invoice(customer, 100, '2021-03-01', {
      exchangeRate: 1.1,
    });
    const note = await creditNote(customer, 50, '2021-04-10', {
      exchangeRate: 1.2,
    });
    await post(`/credit-notes/${note}/apply-invoices`, {
      entries: [{ invoiceId: inv, amount: 50 }],
    });
    await pay(
      customer,
      50,
      '2021-06-20',
      [{ invoiceId: inv, paymentAmount: 50 }],
      { exchangeRate: 1.1 },
    );
    const open = await bill(vendor, 100, '2021-03-01', { exchangeRate: 1.1 });
    const credit = await vendorCredit(vendor, 50, '2021-04-10', {
      exchangeRate: 1.2,
    });
    await post(`/vendor-credits/${credit}/apply-to-bills`, {
      entries: [{ billId: open, amount: 50 }],
    });
    await post('/bill-payments', {
      vendorId: vendor,
      paymentAccountId: bankAccountId,
      paymentDate: '2021-06-20',
      paymentNumber: uuid(),
      exchangeRate: 1.1,
      entries: [{ index: 1, billId: open, paymentAmount: 50 }],
    });

    expect((await contactRow('ar', customer)).columns).toEqual([0, 0, 0, 0]);
    expect((await contactRow('ap', vendor)).columns).toEqual([0, 0, 0, 0]);
  });

  it('nets a revaluation with its reversal the next day', async () => {
    await enableMultiCurrency();
    const customer = await createCustomer('EUR');
    const vendor = await createVendor('EUR');
    await invoice(customer, 100, '2021-04-10', { exchangeRate: 1.1 });
    await bill(vendor, 100, '2021-04-10', { exchangeRate: 1.1 });
    await post('/ob/fx/revaluations', {
      date: '2021-05-15',
      rates: { EUR: 1.3 },
    });

    // On the revaluation date it counts; at the report date the pair is gone.
    const on = { asDate: '2021-05-15' };
    expect((await contactRow('ar', customer, on)).total).toBeCloseTo(130, 2);
    expect((await contactRow('ap', vendor, on)).total).toBeCloseTo(130, 2);
    await expectTiesToLedger('2021-05-15');
    for (const [side, id] of [
      ['ar', customer],
      ['ap', vendor],
    ] as const) {
      const { columns } = await contactRow(side, id);
      expect(columns.map((c: number) => Math.round(c * 100))).toEqual([
        0, 0, 0, 11000,
      ]);
    }
    // The ledger reports have a name for the revaluation rows.
    for (const report of ['journal', 'general-ledger']) {
      await request(app.getHttpServer())
        .get(`/reports/${report}`)
        .query({ fromDate: '2021-05-15', toDate: '2021-05-16' })
        .set(authHeaders())
        .expect(200);
    }
  });

  it('leaves out credits that are not in the filtered branch', async () => {
    const customer = await createCustomer(currency);
    await pay(customer, 35, '2021-06-10');
    // Multi-branch is off in this company, so the payment carries no branch.
    const row = await contactRow('ar', customer, { 'branchesIds[]': branchId });
    expect(row.total).toBe(0);
  });
});
