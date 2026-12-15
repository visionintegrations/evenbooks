import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { journalDocs, yearJournal } from './_utils/ob-projects-helpers';

/**
 * Evenbooks M7-3b: billable expense lines with markup, pulled onto invoices through the
 * B3 wrapper. See docs/evenbooks/design/m7-po-1099-mileage.md (M7-3b).
 */
const auth = (r: request.Test) =>
  r
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);
const api = {
  get: (url: string) => auth(request(app.getHttpServer()).get(url)),
  post: (url: string, body: object) =>
    auth(request(app.getHttpServer()).post(url)).send(body),
  put: (url: string, body: object) =>
    auth(request(app.getHttpServer()).put(url)).send(body),
  delete: (url: string) => auth(request(app.getHttpServer()).delete(url)),
};

const today = new Date().toISOString().slice(0, 10);
/**
 * The ledger checks post their documents in this year and compare only this year's journal. Other specs (and
 * background jobs they leave on the shared queue) post into "today", so an org-wide report for today can move
 * between two reads. No other spec posts in this year.
 */
const YEAR = 2036;
const inYear = `${YEAR}-03-15`;
let customerId: number;
let otherCustomerId: number;
let vendorId: number;
let serviceItemId: number;
let inventoryItemId: number;
let incomeAccountId: number;

const createItem = async (type: 'service' | 'inventory') => {
  const res = await api.post('/items', {
    name: `${faker.commerce.productName()} ${Date.now()}-${faker.string.alphanumeric({ length: 5 })}`,
    type,
    sellable: true,
    purchasable: true,
    sellAccountId: 1026,
    costAccountId: 1019,
    ...(type === 'inventory' ? { inventoryAccountId: 1007 } : {}),
    costPrice: 10,
    sellPrice: 50,
  });
  return Number(res.body.id);
};

const postExpense = (amount: number, over: object = {}, line: object = {}) =>
  api.post('/expenses', {
    exchangeRate: 1,
    paymentAccountId: 1000,
    referenceNo: faker.string.alphanumeric(10),
    publish: true,
    paymentDate: today,
    categories: [
      {
        index: 1,
        expenseAccountId: 1021,
        amount,
        description: 'Materials',
        billable: true,
        billableCustomerId: customerId,
        ...line,
      },
    ],
    ...over,
  });

const charges = async (status = 'unbilled', customer = customerId) =>
  (
    await api.get(
      `/ob/billable-charges?customerId=${customer}&status=${status}`,
    )
  ).body.data as any[];

const arBalance = async (asDate = today) => {
  const res = await api.get(
    `/reports/customer-balance-summary?asDate=${asDate}&customersIds[]=${customerId}`,
  );
  const row = (res.body?.data?.customers || []).find(
    (r: any) => r.id === customerId,
  );
  return row ? Number(row.total.amount) : 0;
};

const invoiceWith = (
  chargeList: object[],
  customer = customerId,
  date = today,
) =>
  api.post('/ob/sale-invoices', {
    customerId: customer,
    invoiceDate: date,
    dueDate: date,
    delivered: true,
    entries: [],
    billableCharges: chargeList,
  });

const ownYearJournal = () => yearJournal(YEAR);

const invoiceCount = async () => {
  const res = await api.get('/sale-invoices?page=1&pageSize=1');
  return Number(res.body?.pagination?.total);
};

const getCharge = async (id: number) =>
  (await api.get(`/ob/billable-charges/${id}`)).body;

/** A plain engine edit (what the web sends when nothing new is pulled in). */
const editInvoice = (id: number, entries: object[], customer = customerId) =>
  api.put(`/sale-invoices/${id}`, {
    customerId: customer,
    invoiceDate: today,
    dueDate: today,
    delivered: true,
    entries,
  });

/**
 * The PUT body packages/web sends when an invoice is edited: it loads the invoice
 * (mapInvoiceDetail) and rebuilds the entries (invoiceBody) with index, itemId,
 * description, quantity and rate only. No sellAccountId, no entry id; an item-less
 * line's itemId is Number(String(null)), which JSON-encodes as null.
 */
const webEdit = async (
  id: number,
  over: object = {},
  mapEntry: (e: any) => any = (e) => e,
) => {
  const got = (await api.get(`/sale-invoices/${id}`)).body;
  const inv = got.data ?? got;
  const entries = [...inv.entries]
    .sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))
    .map((e: any, i: number) =>
      mapEntry({
        index: i + 1,
        itemId: Number(String(e.item_id)),
        description: e.description ?? '',
        quantity: Number(e.quantity),
        rate: Number(e.rate),
      }),
    );
  return api.put(`/sale-invoices/${id}`, {
    customerId: inv.customer_id,
    invoiceDate: String(inv.invoice_date).slice(0, 10),
    dueDate: String(inv.due_date).slice(0, 10),
    invoiceNo: inv.invoice_no,
    referenceNo: inv.reference_no || undefined,
    invoiceMessage: inv.invoice_message || undefined,
    delivered: true,
    entries,
    discount: 0,
    ...over,
  });
};

describe('Evenbooks M7-3b billable expenses (e2e)', () => {
  beforeAll(async () => {
    await api.put('/transactions-locking/cancel-lock', {
      reason: 'Cancel lock for e2e test',
    });
    const mk = async (name: string) =>
      (
        await api.post('/customers', {
          displayName: `${name} ${Date.now()}`,
          customerType: 'business',
          currencyCode: 'USD',
        })
      ).body.id as number;
    customerId = await mk('M7-3b Customer');
    otherCustomerId = await mk('M7-3b Other');
    vendorId = (
      await api.post('/vendors', { displayName: `M7-3b Vendor ${Date.now()}` })
    ).body.id;
    serviceItemId = await createItem('service');
    inventoryItemId = await createItem('inventory');
  });

  it('refuses billable lines while the feature is off', async () => {
    const res = await postExpense(10);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('BILLABLE_DISABLED');
  });

  it('turns the feature on and creates the income account', async () => {
    const res = await api.put('/ob/billable/settings', {
      enabled: true,
      defaultMarkupPercent: 10,
    });
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.default_markup_percent).toBe(10);
    expect(res.body.income_account_id).toBeTruthy();
    expect(res.body.markup_account_id).toBe(res.body.income_account_id);
    incomeAccountId = res.body.income_account_id;
    const bad = await api.put('/ob/billable/settings', {
      defaultMarkupPercent: 1001,
    });
    expect(bad.status).toBe(400);
  });

  it('a billable line on a published expense creates one unbilled charge', async () => {
    const before = (await charges()).length;
    const exp = await postExpense(200);
    expect(exp.status).toBe(201);
    const list = await charges();
    expect(list.length).toBe(before + 1);
    const c = list.find((x) => x.source_id === exp.body.id);
    expect(c).toMatchObject({
      source_type: 'expense',
      source_line_index: 1,
      cost_amount: 200,
      status: 'unbilled',
      description: 'Materials',
    });
  });

  it('marking an existing line billable leaves the ledger unchanged', async () => {
    const exp = await postExpense(
      75,
      { paymentDate: inYear },
      { billable: false, billableCustomerId: null },
    );
    expect(exp.status).toBe(201);
    const before = await ownYearJournal();
    expect(journalDocs(before)).toEqual(
      expect.arrayContaining([`Expense:${exp.body.id}`]),
    );
    const edit = await api.put(`/expenses/${exp.body.id}`, {
      exchangeRate: 1,
      paymentAccountId: 1000,
      referenceNo: faker.string.alphanumeric(10),
      publish: true,
      paymentDate: inYear,
      categories: [
        {
          index: 1,
          expenseAccountId: 1021,
          amount: 75,
          description: 'Materials',
          billable: true,
          billableCustomerId: customerId,
        },
      ],
    });
    expect(edit.status).toBe(200);
    expect(
      (await charges()).find((c) => c.source_id === exp.body.id),
    ).toBeTruthy();
    expect(await ownYearJournal()).toEqual(before);
  });

  it('needs a customer, and refuses inventory items', async () => {
    const res = await postExpense(5, {}, { billableCustomerId: null });
    expect(JSON.stringify(res.body)).toContain('BILLABLE_CUSTOMER_REQUIRED');
    const bill = await api.post('/bills', {
      vendorId,
      billDate: today,
      dueDate: today,
      billNumber: faker.string.alphanumeric(10),
      open: true,
      entries: [
        {
          index: 1,
          itemId: inventoryItemId,
          quantity: 1,
          rate: 10,
          billable: true,
          billableCustomerId: customerId,
        },
      ],
    });
    expect(bill.status).toBe(400);
    expect(JSON.stringify(bill.body)).toContain('BILLABLE_INVENTORY_ITEM');
  });

  it('a draft bill creates no charge; opening it does', async () => {
    const bill = await api.post('/bills', {
      vendorId,
      billDate: today,
      dueDate: today,
      billNumber: faker.string.alphanumeric(10),
      open: false,
      entries: [
        {
          index: 1,
          itemId: serviceItemId,
          quantity: 2,
          rate: 25,
          billable: true,
          billableCustomerId: customerId,
        },
      ],
    });
    expect(bill.status).toBe(201);
    const of = async () =>
      (await charges()).filter(
        (c) => c.source_type === 'bill' && c.source_id === bill.body.id,
      );
    expect(await of()).toHaveLength(0);
    const opened = await auth(
      request(app.getHttpServer()).patch(`/bills/${bill.body.id}/open`),
    );
    expect(opened.status).toBe(200);
    const list = await of();
    expect(list).toHaveLength(1);
    expect(list[0].cost_amount).toBe(50);
  });

  it('invoices a charge at 10 %, locks the line, releases on void, and re-bills', async () => {
    const exp = await postExpense(200);
    const charge = (await charges()).find((c) => c.source_id === exp.body.id);
    const arBefore = await arBalance();

    const inv = await invoiceWith([{ id: charge.id }]);
    expect(inv.status).toBe(201);
    const invoice = (await api.get(`/sale-invoices/${inv.body.id}`)).body;
    const data = invoice.data ?? invoice;
    expect(Number(data.total)).toBe(220);
    expect(data.entries[0].sell_account_id).toBe(incomeAccountId);
    expect(await arBalance()).toBe(arBefore + 220);

    const billed = (await api.get(`/ob/billable-charges/${charge.id}`)).body;
    expect(billed).toMatchObject({
      status: 'billed',
      invoice_id: inv.body.id,
      markup_percent: 10,
      markup_amount: 20,
      amount: 220,
    });
    const expense = (await api.get(`/expenses/${exp.body.id}`)).body;
    expect(Number((expense.data ?? expense).invoiced_amount)).toBe(200);

    // Billed line: amount change refused, memo change allowed.
    const base = (expense.data ?? expense) as any;
    const editBody = (line: object) => ({
      exchangeRate: 1,
      paymentAccountId: 1000,
      referenceNo: base.reference_no,
      paymentDate: today,
      publish: true,
      categories: [
        {
          index: 1,
          expenseAccountId: 1021,
          amount: 200,
          description: 'Materials',
          billable: true,
          billableCustomerId: customerId,
          ...line,
        },
      ],
    });
    const bad = await api.put(
      `/expenses/${exp.body.id}`,
      editBody({ amount: 210 }),
    );
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('BILLABLE_LINE_BILLED');
    const memo = await api.put(
      `/expenses/${exp.body.id}`,
      editBody({ description: 'Materials (site 2)' }),
    );
    expect(memo.status).toBe(200);

    // A1 guard: the billed expense can't be voided.
    const voidExp = await api.post(`/expenses/${exp.body.id}/void`, {
      reason: 'try',
    });
    expect(voidExp.status).toBe(400);

    // Another invoice can't take the billed charge.
    const again = await invoiceWith([{ id: charge.id }]);
    expect(JSON.stringify(again.body)).toContain('BILLABLE_CHARGE_NOT_OPEN');

    const voided = await api.post(`/sale-invoices/${inv.body.id}/void`, {
      reason: 'M7-3b release',
    });
    expect(voided.status).toBe(200);
    const released = (await api.get(`/ob/billable-charges/${charge.id}`)).body;
    expect(released.status).toBe('unbilled');
    expect(released.invoice_id).toBeNull();
    const exp2 = (await api.get(`/expenses/${exp.body.id}`)).body;
    expect(Number((exp2.data ?? exp2).invoiced_amount)).toBe(0);
    expect(await arBalance()).toBe(arBefore);

    const rebill = await invoiceWith([{ id: charge.id, markupPercent: 0 }]);
    expect(rebill.status).toBe(201);
    await api.post(`/sale-invoices/${rebill.body.id}/void`, { reason: 'x' });

    // Unbilled again: now the expense void succeeds and removes the charge.
    const voidOk = await api.post(`/expenses/${exp.body.id}/void`, {
      reason: 'ok',
    });
    expect(voidOk.status).toBe(200);
    const gone = await api.get(`/ob/billable-charges/${charge.id}`);
    expect(gone.status).toBe(404);
  });

  it('rejects another customer, a bad markup, and a missing charge', async () => {
    const exp = await postExpense(30);
    const charge = (await charges()).find((c) => c.source_id === exp.body.id);
    const other = await invoiceWith([{ id: charge.id }], otherCustomerId);
    expect(JSON.stringify(other.body)).toContain('BILLABLE_CUSTOMER_MISMATCH');
    const bad = await invoiceWith([{ id: charge.id, markupPercent: -1 }]);
    expect(JSON.stringify(bad.body)).toContain('BILLABLE_MARKUP_INVALID');
    const missing = await invoiceWith([{ id: 99999999 }]);
    expect(missing.status).toBe(404);
  });

  it('two parallel invoices for one charge: exactly one succeeds', async () => {
    const exp = await postExpense(40);
    const charge = (await charges()).find((c) => c.source_id === exp.body.id);
    const countBefore = await invoiceCount();
    const arBefore = await arBalance();
    const [a, b] = await Promise.all([
      invoiceWith([{ id: charge.id }]),
      invoiceWith([{ id: charge.id }]),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 400]);
    const loser = a.status === 400 ? a : b;
    expect(JSON.stringify(loser.body)).toContain('BILLABLE_CHARGE_NOT_OPEN');
    // The losing request wrote nothing: one invoice, one 44.00 A/R increase.
    expect(await invoiceCount()).toBe(countBefore + 1);
    expect(await arBalance()).toBe(arBefore + 44);
    const winner = a.status === 201 ? a : b;
    expect((await getCharge(charge.id)).invoice_id).toBe(winner.body.id);
  });

  it('deleting an earlier line keeps a later charge billed and re-points its index', async () => {
    const e1 = await postExpense(10, {}, { description: 'Gravel' });
    const e2 = await postExpense(20, {}, { description: 'Sand' });
    const list = await charges();
    const c1 = list.find((c) => c.source_id === e1.body.id);
    const c2 = list.find((c) => c.source_id === e2.body.id);
    const inv = await invoiceWith([
      { id: c1.id, markupPercent: 0 },
      { id: c2.id, markupPercent: 0 },
    ]);
    expect(inv.status).toBe(201);
    expect((await getCharge(c2.id)).invoice_line_index).toBe(2);
    // The web renumbers the remaining line to 1.
    const edit = await editInvoice(inv.body.id, [
      {
        index: 1,
        description: 'Sand',
        quantity: 1,
        rate: 20,
        sellAccountId: incomeAccountId,
      },
    ]);
    expect(edit.status).toBe(200);
    expect(await getCharge(c2.id)).toMatchObject({
      status: 'billed',
      invoice_id: inv.body.id,
      invoice_line_index: 1,
    });
    expect((await getCharge(c1.id)).status).toBe('unbilled');
  });

  it('refuses to change the customer of an invoice with billable charges', async () => {
    const exp = await postExpense(15);
    const charge = (await charges()).find((c) => c.source_id === exp.body.id);
    const inv = await invoiceWith([{ id: charge.id, markupPercent: 0 }]);
    expect(inv.status).toBe(201);
    const edit = await editInvoice(
      inv.body.id,
      [
        {
          index: 1,
          description: 'Materials',
          quantity: 1,
          rate: 15,
          sellAccountId: incomeAccountId,
        },
      ],
      otherCustomerId,
    );
    expect(edit.status).toBe(400);
    expect(JSON.stringify(edit.body)).toContain('BILLABLE_CUSTOMER_MISMATCH');
    const after = await getCharge(charge.id);
    expect(after).toMatchObject({ status: 'billed', invoice_id: inv.body.id });
    const invoice = (await api.get(`/sale-invoices/${inv.body.id}`)).body;
    expect((invoice.data ?? invoice).customer_id).toBe(customerId);
  });

  it('a plain engine edit that drops the pulled line releases the charge', async () => {
    const exp = await postExpense(60);
    const charge = (await charges()).find((c) => c.source_id === exp.body.id);
    const inv = await invoiceWith([{ id: charge.id }]);
    expect(inv.status).toBe(201);
    const edit = await api.put(`/sale-invoices/${inv.body.id}`, {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      entries: [{ index: 1, itemId: serviceItemId, quantity: 1, rate: 5 }],
    });
    expect(edit.status).toBe(200);
    const after = (await api.get(`/ob/billable-charges/${charge.id}`)).body;
    expect(after.status).toBe('unbilled');
  });

  it('a web-shaped edit (memo, markup amount) keeps the charges billed and linked', async () => {
    const accounts = (await api.get('/accounts')).body;
    const list = (accounts.accounts ?? accounts.data ?? accounts) as any[];
    const markupAcc = list.find(
      (a) => a.account_type === 'income' && a.id !== incomeAccountId,
    );
    await api.put('/ob/billable/settings', { markupAccountId: markupAcc.id });
    try {
      const exp = await postExpense(100, { paymentDate: inYear });
      const charge = (await charges()).find((c) => c.source_id === exp.body.id);
      const inv = await invoiceWith([{ id: charge.id }], customerId, inYear);
      expect(inv.status).toBe(201);
      const arAsOf = `${YEAR}-12-31`;
      const arBefore = await arBalance(arAsOf);
      const glBefore = await ownYearJournal();
      expect(journalDocs(glBefore)).toEqual(
        expect.arrayContaining([
          `Expense:${exp.body.id}`,
          `SaleInvoice:${inv.body.id}`,
        ]),
      );
      const linkBefore = await getCharge(charge.id);
      expect(linkBefore).toMatchObject({
        status: 'billed',
        invoice_line_index: 1,
        invoice_markup_line_index: 2,
        markup_amount: 10,
      });

      // Edit only the memo: the body the web builds (invoiceBody) from the loaded invoice
      // (mapInvoiceDetail): no sellAccountId, and itemId Number(String(null)) -> NaN -> null.
      const memo = await webEdit(inv.body.id, { invoiceMessage: 'Thanks' });
      expect({ status: memo.status, body: memo.body }).toMatchObject({
        status: 200,
      });
      expect(await getCharge(charge.id)).toMatchObject({
        status: 'billed',
        invoice_id: inv.body.id,
        invoice_line_index: 1,
        invoice_markup_line_index: 2,
        markup_amount: 10,
      });
      expect(await arBalance(arAsOf)).toBe(arBefore);
      expect(await ownYearJournal()).toEqual(glBefore);
      const invoice = (await api.get(`/sale-invoices/${inv.body.id}`)).body;
      const data = invoice.data ?? invoice;
      expect(data.entries.map((e: any) => e.sell_account_id)).toEqual([
        incomeAccountId,
        markupAcc.id,
      ]);

      // Change the markup line's amount the same way: the charge follows the line.
      const markup = await webEdit(inv.body.id, {}, (e) =>
        e.index === 2 ? { ...e, rate: 15 } : e,
      );
      expect({ status: markup.status, body: markup.body }).toMatchObject({
        status: 200,
      });
      expect(await getCharge(charge.id)).toMatchObject({
        status: 'billed',
        invoice_id: inv.body.id,
        markup_amount: 15,
        invoice_markup_line_index: 2,
      });
      expect(await arBalance(arAsOf)).toBe(arBefore + 5);
    } finally {
      await api.put('/ob/billable/settings', {
        markupAccountId: incomeAccountId,
      });
    }
  });

  it('separate markup account: two lines that tie out', async () => {
    const accounts = (await api.get('/accounts')).body;
    const list = (accounts.accounts ?? accounts.data ?? accounts) as any[];
    const markupAcc = list.find(
      (a) => a.account_type === 'income' && a.id !== incomeAccountId,
    );
    const set = await api.put('/ob/billable/settings', {
      markupAccountId: markupAcc.id,
    });
    expect(set.body.markup_account_id).toBe(markupAcc.id);
    const exp = await postExpense(200);
    const charge = (await charges()).find((c) => c.source_id === exp.body.id);
    const inv = await invoiceWith([{ id: charge.id }]);
    expect(inv.status).toBe(201);
    const invoice = (await api.get(`/sale-invoices/${inv.body.id}`)).body;
    const data = invoice.data ?? invoice;
    expect(Number(data.total)).toBe(220);
    expect(data.entries).toHaveLength(2);
    expect(data.entries.map((e: any) => e.sell_account_id)).toEqual([
      incomeAccountId,
      markupAcc.id,
    ]);

    const cost = {
      index: 1,
      description: 'Materials',
      quantity: 1,
      rate: 200,
      sellAccountId: incomeAccountId,
    };
    const markup = (rate: number) => ({
      index: 2,
      description: 'Markup',
      quantity: 1,
      rate,
      sellAccountId: markupAcc.id,
    });
    // Changing only the markup line keeps the charge; markup follows the line.
    expect((await editInvoice(inv.body.id, [cost, markup(30)])).status).toBe(
      200,
    );
    expect(await getCharge(charge.id)).toMatchObject({
      status: 'billed',
      markup_amount: 30,
      invoice_line_index: 1,
      invoice_markup_line_index: 2,
    });
    // Removing only the markup line keeps the charge and clears the markup link.
    expect((await editInvoice(inv.body.id, [cost])).status).toBe(200);
    expect(await getCharge(charge.id)).toMatchObject({
      status: 'billed',
      markup_amount: 0,
      invoice_line_index: 1,
      invoice_markup_line_index: null,
    });
    // Removing the cost line releases it.
    expect(
      (
        await editInvoice(inv.body.id, [
          { index: 1, itemId: serviceItemId, quantity: 1, rate: 5 },
        ])
      ).status,
    ).toBe(200);
    expect((await getCharge(charge.id)).status).toBe('unbilled');
    await api.put('/ob/billable/settings', {
      markupAccountId: incomeAccountId,
    });
  });
});
