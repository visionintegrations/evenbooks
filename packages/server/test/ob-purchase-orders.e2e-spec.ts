import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import {
  journalDocs,
  postAnchorExpense,
  yearJournal,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M7-3c: purchase orders (non-posting), received onto bills and expenses
 * through /ob/bills and /ob/expenses. See docs/evenbooks/design/m7-po-1099-mileage.md.
 */
const auth = (r: request.Test) =>
  r
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);
const api = {
  get: (url: string) => auth(request(app.getHttpServer()).get(url)),
  post: (url: string, body: object = {}) =>
    auth(request(app.getHttpServer()).post(url)).send(body),
  put: (url: string, body: object) =>
    auth(request(app.getHttpServer()).put(url)).send(body),
  patch: (url: string) => auth(request(app.getHttpServer()).patch(url)),
  delete: (url: string) => auth(request(app.getHttpServer()).delete(url)),
};

const today = new Date().toISOString().slice(0, 10);
/**
 * AT1 dates its purchase order in this year and compares only this year's journal: other specs (and
 * background jobs they leave on the shared queue) post into "today". No other spec posts in this year.
 */
const YEAR = 2037;
const FREIGHT_ACCOUNT = 1021; // seeded expense account
// Item accounts are looked up by type: seeded ids differ between companies.
const itemAccounts = { sell: 0, cost: 0, inventory: 0 };
const flattenAccounts = (list: any[]): any[] =>
  list.flatMap((a) => [a, ...flattenAccounts(a.children ?? [])]);
const loadItemAccounts = async () => {
  const body = (await api.get('/accounts')).body;
  const list = flattenAccounts(body.accounts ?? body.data ?? body);
  const byType = (t: string) => list.find((a) => a.account_type === t)?.id;
  itemAccounts.sell = byType('income');
  itemAccounts.cost = byType('cost-of-goods-sold');
  itemAccounts.inventory = byType('inventory');
};
let vendorId: number;
let otherVendorId: number;
let customerId: number;
let widgetId: number; // inventory item
let serviceId: number;

const createItem = async (type: 'service' | 'inventory') => {
  const res = await api.post('/items', {
    name: `PO ${type} ${Date.now()}-${faker.string.alphanumeric({ length: 5 })}`,
    type,
    sellable: true,
    purchasable: true,
    sellAccountId: itemAccounts.sell,
    costAccountId: itemAccounts.cost,
    ...(type === 'inventory'
      ? { inventoryAccountId: itemAccounts.inventory }
      : {}),
    costPrice: 5,
    sellPrice: 10,
  });
  expect(res.status).toBe(201);
  return Number(res.body.id);
};

const newPo = (over: object = {}) =>
  api.post('/ob/purchase-orders', {
    vendorId,
    poDate: today,
    lines: [
      { lineType: 'item', itemId: widgetId, quantity: 10, rate: 5 },
      {
        lineType: 'category',
        accountId: FREIGHT_ACCOUNT,
        amount: 30,
        description: 'Freight',
      },
    ],
    ...over,
  });

const getPo = async (id: number) =>
  (await api.get(`/ob/purchase-orders/${id}`)).body;

const billNo = () => `PO-B-${Date.now()}-${faker.string.alphanumeric(4)}`;

const receiveBill = (
  lines: object[],
  over: object = {},
  entries: object[] = [],
) =>
  api.post('/ob/bills', {
    vendorId,
    billNumber: billNo(),
    billDate: today,
    dueDate: today,
    open: true,
    entries,
    purchaseOrderLines: lines,
    ...over,
  });

const line = (po: any, type: 'item' | 'category') =>
  po.lines.find((l: any) => l.line_type === type);

describe('Evenbooks M7-3c purchase orders (e2e)', () => {
  beforeAll(async () => {
    await api.put('/transactions-locking/cancel-lock', {
      reason: 'Cancel lock for e2e test',
    });
    vendorId = (
      await api.post('/vendors', { displayName: `M7-3c Vendor ${Date.now()}` })
    ).body.id;
    otherVendorId = (
      await api.post('/vendors', { displayName: `M7-3c Other ${Date.now()}` })
    ).body.id;
    customerId = (
      await api.post('/customers', {
        displayName: `M7-3c Customer ${Date.now()}`,
        customerType: 'business',
        currencyCode: 'USD',
      })
    ).body.id;
    await loadItemAccounts();
    widgetId = await createItem('inventory');
    serviceId = await createItem('service');
  });

  it('create, edit, close and delete leave the ledger unchanged (AT1)', async () => {
    const anchorId = await postAnchorExpense(`${YEAR}-01-10`);
    const before = await yearJournal(YEAR);
    expect(journalDocs(before)).toEqual(
      expect.arrayContaining([`Expense:${anchorId}`]),
    );
    const poDate = `${YEAR}-06-01`;
    const po = await newPo({ poDate });
    expect(po.status).toBe(201);
    expect(po.body.total).toBe(80);
    expect(po.body.status).toBe('open');
    const id = po.body.id;
    const edited = await api.put(`/ob/purchase-orders/${id}`, {
      vendorId,
      poDate,
      memo: 'edited',
      lines: po.body.lines.map((l: any) => ({
        id: l.id,
        lineType: l.line_type,
        itemId: l.item_id ?? undefined,
        accountId: l.account_id ?? undefined,
        quantity: l.quantity,
        rate: l.rate,
        amount: l.line_type === 'category' ? 40 : undefined,
        description: l.description ?? undefined,
      })),
    });
    expect(edited.status).toBe(200);
    expect(edited.body.total).toBe(90);
    const closed = await api.post(`/ob/purchase-orders/${id}/close`);
    expect(closed.body.status).toBe('closed');
    const reopened = await api.post(`/ob/purchase-orders/${id}/reopen`);
    expect(reopened.body.status).toBe('open');
    const del = await api.delete(`/ob/purchase-orders/${id}`);
    expect(del.status).toBe(200);
    expect((await api.get(`/ob/purchase-orders/${id}`)).status).toBe(404);
    expect(await yearJournal(YEAR)).toEqual(before);
  });

  it('auto-numbers and rejects a duplicate typed number (AT2)', async () => {
    const a = await newPo();
    const b = await newPo();
    expect(Number(b.body.po_number)).toBe(Number(a.body.po_number) + 1);
    const dup = await newPo({ poNumber: a.body.po_number });
    expect(dup.status).toBe(400);
    expect(JSON.stringify(dup.body)).toContain('PO_NUMBER_EXISTS');
  });

  let workedPoId: number;
  let secondBillId: number;

  it('worked example: partial receipt, auto close, void re-opens with 6/10 (AT3)', async () => {
    const po = await newPo();
    workedPoId = po.body.id;
    const widget = line(po.body, 'item');
    const freight = line(po.body, 'category');

    const b9 = await receiveBill([
      { purchaseOrderLineId: widget.id, quantity: 6 },
      { purchaseOrderLineId: freight.id },
    ]);
    expect(b9.status).toBe(201);
    let state = await getPo(workedPoId);
    expect(state.status).toBe('open');
    expect(line(state, 'item').received_quantity).toBe(6);
    expect(line(state, 'category').received).toBe(true);
    const bill9 = (await api.get(`/bills/${b9.body.id}`)).body;
    expect(Number(bill9.amount ?? bill9.total)).toBe(60);
    const linked = (await api.get(`/ob/bills/${b9.body.id}/purchase-orders`))
      .body.data;
    expect(linked.map((p: any) => p.id)).toEqual([workedPoId]);

    const b10 = await receiveBill([{ purchaseOrderLineId: widget.id }]);
    expect(b10.status).toBe(201);
    secondBillId = b10.body.id;
    state = await getPo(workedPoId);
    expect(state.status).toBe('closed');
    expect(line(state, 'item').received_quantity).toBe(10);

    const voided = await api.post(`/bills/${secondBillId}/void`, {
      reason: 'e2e',
    });
    expect(voided.status).toBe(200);
    state = await getPo(workedPoId);
    expect(state.status).toBe('open');
    expect(line(state, 'item').received_quantity).toBe(6);
    expect(line(state, 'item').remaining).toBe(4);
  });

  it('a category line closes from an expense; an inventory line onto an expense fails (AT4)', async () => {
    const po = await api.post('/ob/purchase-orders', {
      vendorId,
      poDate: today,
      lines: [
        { lineType: 'category', accountId: FREIGHT_ACCOUNT, amount: 25 },
        { lineType: 'item', itemId: widgetId, quantity: 2, rate: 5 },
        { lineType: 'item', itemId: serviceId, quantity: 3, rate: 4 },
      ],
    });
    expect(po.status).toBe(201);
    const [cat, inv, svc] = po.body.lines;
    const expense = (lines: object[]) =>
      api.post('/ob/expenses', {
        paymentAccountId: 1000,
        paymentDate: today,
        payeeId: vendorId,
        publish: true,
        categories: [],
        purchaseOrderLines: lines,
      });
    const bad = await expense([{ purchaseOrderLineId: inv.id }]);
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('PO_ITEM_NEEDS_BILL');
    const ok = await expense([
      { purchaseOrderLineId: cat.id },
      { purchaseOrderLineId: svc.id },
    ]);
    expect(ok.status).toBe(201);
    const state = await getPo(po.body.id);
    expect(state.lines[0].received).toBe(true);
    expect(state.lines[2].received_quantity).toBe(3);
    expect(state.status).toBe('open'); // inventory line still open
    const exp = (await api.get(`/expenses/${ok.body.id}`)).body;
    expect(Number(exp.total_amount ?? exp.amount)).toBe(37);
  });

  it('a billable PO line carries onto the bill and makes a charge when opened (AT5)', async () => {
    const settings = await api.put('/ob/billable/settings', { enabled: true });
    expect(settings.status).toBe(200);
    const po = await api.post('/ob/purchase-orders', {
      vendorId,
      poDate: today,
      lines: [
        {
          lineType: 'category',
          accountId: FREIGHT_ACCOUNT,
          amount: 45,
          billable: true,
          billableCustomerId: customerId,
        },
      ],
    });
    expect(po.status).toBe(201);
    const draft = await receiveBill(
      [{ purchaseOrderLineId: po.body.lines[0].id }],
      { open: false },
    );
    expect(draft.status).toBe(201);
    const charges = async () =>
      (
        await api.get(
          `/ob/billable-charges?customerId=${customerId}&status=unbilled`,
        )
      ).body.data.filter((c: any) => c.source_id === draft.body.id);
    expect(await charges()).toHaveLength(0);
    const opened = await api.patch(`/bills/${draft.body.id}/open`);
    expect(opened.status).toBe(200);
    const list = await charges();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ source_type: 'bill', cost_amount: 45 });
    await api.put('/ob/billable/settings', { enabled: false });
  });

  it('a draft bill keeps its PO links but receives nothing until it is opened', async () => {
    const po = await newPo();
    const widget = line(po.body, 'item');
    const freight = line(po.body, 'category');
    const draft = await receiveBill(
      [{ purchaseOrderLineId: widget.id }, { purchaseOrderLineId: freight.id }],
      { open: false },
    );
    expect(draft.status).toBe(201);
    const linked = (await api.get(`/ob/bills/${draft.body.id}/purchase-orders`))
      .body.data;
    expect(linked.map((p: any) => p.id)).toEqual([po.body.id]);

    let state = await getPo(po.body.id);
    expect(state.status).toBe('open');
    expect(line(state, 'item').received_quantity).toBe(0);
    expect(line(state, 'item').remaining).toBe(10);
    expect(line(state, 'category').received).toBe(false);
    const report = await api.get(
      `/ob/reports/open-purchase-orders?vendorId=${vendorId}`,
    );
    const rows = report.body.rows.filter(
      (r: any) => r.purchase_order_id === po.body.id,
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((r: any) => r.line_type === 'item')).toMatchObject({
      received_quantity: 0,
      remaining_quantity: 10,
    });

    // The line stays available: a second draft may pull it too.
    const second = await receiveBill([{ purchaseOrderLineId: widget.id }], {
      open: false,
    });
    expect(second.status).toBe(201);
    expect((await getPo(po.body.id)).status).toBe('open');

    const opened = await api.patch(`/bills/${draft.body.id}/open`);
    expect(opened.status).toBe(200);
    state = await getPo(po.body.id);
    expect(line(state, 'item').received_quantity).toBe(10);
    expect(line(state, 'category').received).toBe(true);
    expect(state.status).toBe('closed');

    // Deleting the still-draft second bill changes nothing.
    const del = await api.delete(`/bills/${second.body.id}`);
    expect(del.status).toBe(200);
    state = await getPo(po.body.id);
    expect(line(state, 'item').received_quantity).toBe(10);
    expect(state.status).toBe('closed');
  });

  it('a plain engine bill edit that drops the received line re-opens the PO (AT6)', async () => {
    const po = await newPo();
    const widget = line(po.body, 'item');
    const freight = line(po.body, 'category');
    const number = billNo();
    const bill = await receiveBill(
      [{ purchaseOrderLineId: widget.id }, { purchaseOrderLineId: freight.id }],
      { billNumber: number },
    );
    expect(bill.status).toBe(201);
    expect((await getPo(po.body.id)).status).toBe('closed');
    const stored = (await api.get(`/bills/${bill.body.id}`)).body;
    const keep = stored.entries.find((e: any) => !e.item_id);
    const edit = await api.put(`/bills/${bill.body.id}`, {
      vendorId,
      billNumber: number,
      billDate: today,
      dueDate: today,
      entries: [
        {
          index: keep.index,
          costAccountId: keep.cost_account_id,
          quantity: 1,
          rate: 30,
          description: keep.description,
        },
      ],
    });
    expect(edit.status).toBe(200);
    const state = await getPo(po.body.id);
    expect(state.status).toBe('open');
    expect(line(state, 'item').received_quantity).toBe(0);
    expect(line(state, 'category').received).toBe(true);
  });

  // What the web sends on edit: each stored line's entry id (so receipts follow it), renumbered 1..n.
  const reEntries = (entries: any[], withIds = true) =>
    entries.map((e, i) => ({
      ...(withIds ? { id: e.id } : {}),
      index: i + 1,
      quantity: e.quantity,
      rate: e.rate,
      description: e.description ?? undefined,
      ...(e.item_id
        ? { itemId: e.item_id }
        : { costAccountId: e.cost_account_id }),
    }));
  const receivedState = async (poId: number) => {
    const po = await getPo(poId);
    return {
      status: po.status,
      lines: po.lines.map((l: any) => [
        l.id,
        l.received_quantity,
        l.received_amount,
      ]),
    };
  };

  it('re-saving a received bill with lines reordered and renumbered keeps the receipts', async () => {
    const po = await newPo();
    const number = billNo();
    const bill = await receiveBill(
      po.body.lines.map((l: any) => ({ purchaseOrderLineId: l.id })),
      { billNumber: number },
    );
    expect(bill.status).toBe(201);
    const before = await receivedState(po.body.id);
    expect(before.status).toBe('closed');
    const stored = (await api.get(`/bills/${bill.body.id}`)).body;
    const sorted = [...stored.entries].sort((a, b) => a.index - b.index);
    expect(sorted[0].item_id).toBeTruthy(); // Widget first, as "Add to bill" appends it
    // What the web form sends: category lines first, renumbered 1..n, memo changed.
    const catsFirst = [
      ...sorted.filter((e) => !e.item_id),
      ...sorted.filter((e) => e.item_id),
    ];
    const edit = await api.put(`/bills/${bill.body.id}`, {
      vendorId,
      billNumber: number,
      billDate: today,
      dueDate: today,
      note: 'memo only',
      entries: reEntries(catsFirst),
    });
    expect(edit.status).toBe(200);
    expect(await receivedState(po.body.id)).toEqual(before);
  });

  it('deleting a non-received line above received ones keeps the receipts', async () => {
    const po = await newPo();
    const number = billNo();
    const bill = await receiveBill(
      po.body.lines.map((l: any) => ({ purchaseOrderLineId: l.id })),
      { billNumber: number },
      [
        {
          index: 1,
          costAccountId: FREIGHT_ACCOUNT,
          quantity: 1,
          rate: 7,
          description: 'Unrelated',
        },
      ],
    );
    expect(bill.status).toBe(201);
    const before = await receivedState(po.body.id);
    expect(before.status).toBe('closed');
    const stored = (await api.get(`/bills/${bill.body.id}`)).body;
    const rest = [...stored.entries]
      .sort((a, b) => a.index - b.index)
      .filter((e) => e.description !== 'Unrelated');
    expect(rest).toHaveLength(2);
    const edit = await api.put(`/bills/${bill.body.id}`, {
      vendorId,
      billNumber: number,
      billDate: today,
      dueDate: today,
      entries: reEntries(rest),
    });
    expect(edit.status).toBe(200);
    expect(await receivedState(po.body.id)).toEqual(before);
  });

  const editBill = (id: number, number: string, entries: object[]) =>
    api.put(`/bills/${id}`, {
      vendorId,
      billNumber: number,
      billDate: today,
      dueDate: today,
      entries,
    });
  const storedEntries = async (billId: number) =>
    [...(await api.get(`/bills/${billId}`)).body.entries].sort(
      (a: any, b: any) => a.index - b.index,
    );

  it('deleting the received line never hands its receipt to an unreceived line of the same item (ids or not)', async () => {
    for (const withIds of [true, false]) {
      const po = await newPo();
      const widget = line(po.body, 'item');
      const number = billNo();
      // Line 1: widget qty 9 typed by the user (not received); line 2: the received widget qty 10.
      const bill = await receiveBill(
        [{ purchaseOrderLineId: widget.id }],
        { billNumber: number },
        [{ index: 1, itemId: widgetId, quantity: 9, rate: 5 }],
      );
      expect(bill.status).toBe(201);
      expect(line(await getPo(po.body.id), 'item').received_quantity).toBe(10);
      const unreceived = (await storedEntries(bill.body.id)).filter(
        (e: any) => Number(e.quantity) === 9,
      );
      const edit = await editBill(
        bill.body.id,
        number,
        reEntries(unreceived, withIds),
      );
      expect(edit.status).toBe(200);
      expect(line(await getPo(po.body.id), 'item').received_quantity).toBe(0);
    }
  });

  it('with entry ids, a received line edited to a new quantity keeps its receipt (not its identical twin)', async () => {
    const po = await newPo();
    const widget = line(po.body, 'item');
    const number = billNo();
    const bill = await receiveBill(
      [{ purchaseOrderLineId: widget.id }],
      { billNumber: number },
      [
        {
          index: 1,
          itemId: widgetId,
          quantity: 10,
          rate: 5,
          description: 'Twin',
        },
      ],
    );
    expect(bill.status).toBe(201);
    const entries = await storedEntries(bill.body.id);
    const received = entries.find((e: any) => e.description !== 'Twin');
    const edit = await editBill(
      bill.body.id,
      number,
      reEntries(
        entries.map((e: any) =>
          e.id === received.id ? { ...e, quantity: 8 } : e,
        ),
      ),
    );
    expect(edit.status).toBe(200);
    const state = await getPo(po.body.id);
    expect(line(state, 'item').received_quantity).toBe(8);
    expect(state.status).toBe('open');
  });

  it('an entry id from another bill or expense is refused and changes nothing', async () => {
    const plainBill = async (rate: number) => {
      const number = billNo();
      const res = await api.post('/bills', {
        vendorId,
        billNumber: number,
        billDate: today,
        dueDate: today,
        open: true,
        entries: [
          {
            index: 1,
            costAccountId: FREIGHT_ACCOUNT,
            quantity: 1,
            rate,
            description: `Plain ${rate}`,
          },
        ],
      });
      expect(res.status).toBe(201);
      return { id: Number(res.body.id), number };
    };
    const victim = await plainBill(11);
    const attacker = await plainBill(12);
    const victimBefore = await storedEntries(victim.id);
    const stolen = {
      id: victimBefore[0].id,
      index: 1,
      costAccountId: FREIGHT_ACCOUNT,
      quantity: 1,
      rate: 99,
      description: 'Hijacked',
    };
    const viaEngine = await editBill(attacker.id, attacker.number, [stolen]);
    expect(viaEngine.status).toBe(400);
    expect(JSON.stringify(viaEngine.body)).toContain('ENTRIES_IDS_NOT_FOUND');
    const viaOb = await api.put(`/ob/bills/${attacker.id}`, {
      vendorId,
      billNumber: attacker.number,
      billDate: today,
      dueDate: today,
      entries: [stolen],
    });
    expect(viaOb.status).toBe(400);
    expect(await storedEntries(victim.id)).toEqual(victimBefore);

    const expenseBody = (categories: object[]) => ({
      paymentAccountId: 1000,
      paymentDate: today,
      payeeId: vendorId,
      publish: true,
      categories,
    });
    const victimExp = await api.post(
      '/expenses',
      expenseBody([
        { index: 1, expenseAccountId: FREIGHT_ACCOUNT, amount: 13 },
      ]),
    );
    const attackerExp = await api.post(
      '/expenses',
      expenseBody([
        { index: 1, expenseAccountId: FREIGHT_ACCOUNT, amount: 14 },
      ]),
    );
    expect(victimExp.status).toBe(201);
    expect(attackerExp.status).toBe(201);
    const victimCats = (await api.get(`/expenses/${victimExp.body.id}`)).body
      .categories;
    const hijack = await api.put(
      `/expenses/${attackerExp.body.id}`,
      expenseBody([
        {
          id: victimCats[0].id,
          index: 1,
          expenseAccountId: FREIGHT_ACCOUNT,
          amount: 99,
        },
      ]),
    );
    expect(hijack.status).toBe(400);
    expect(JSON.stringify(hijack.body)).toContain('ENTRIES_IDS_NOT_FOUND');
    const hijackOb = await api.put(
      `/ob/expenses/${attackerExp.body.id}`,
      expenseBody([
        {
          id: victimCats[0].id,
          index: 1,
          expenseAccountId: FREIGHT_ACCOUNT,
          amount: 99,
        },
      ]),
    );
    expect(hijackOb.status).toBe(400);
    expect(JSON.stringify(hijackOb.body)).toContain('ENTRIES_IDS_NOT_FOUND');
    const after = (await api.get(`/expenses/${victimExp.body.id}`)).body
      .categories;
    expect(after.map((c: any) => [c.id, Number(c.amount)])).toEqual(
      victimCats.map((c: any) => [c.id, Number(c.amount)]),
    );
  });

  it('the same entry id twice in one edit is refused (bills and expenses) and changes nothing', async () => {
    const number = billNo();
    const bill = await api.post('/bills', {
      vendorId,
      billNumber: number,
      billDate: today,
      dueDate: today,
      open: true,
      entries: [
        {
          index: 1,
          costAccountId: FREIGHT_ACCOUNT,
          quantity: 2,
          rate: 5,
          description: 'Dup',
        },
      ],
    });
    expect(bill.status).toBe(201);
    const billBefore = (await api.get(`/bills/${bill.body.id}`)).body;
    const entryId = billBefore.entries[0].id;
    const dupEntries = [
      {
        id: entryId,
        index: 1,
        costAccountId: FREIGHT_ACCOUNT,
        quantity: 2,
        rate: 5,
        description: 'Dup',
      },
      {
        id: entryId,
        index: 2,
        costAccountId: FREIGHT_ACCOUNT,
        quantity: 3,
        rate: 5,
        description: 'Dup',
      },
    ];
    const viaEngine = await editBill(bill.body.id, number, dupEntries);
    expect(viaEngine.status).toBe(400);
    expect(JSON.stringify(viaEngine.body)).toContain('ENTRIES_IDS_DUPLICATE');
    const viaOb = await api.put(`/ob/bills/${bill.body.id}`, {
      vendorId,
      billNumber: number,
      billDate: today,
      dueDate: today,
      entries: dupEntries,
    });
    expect(viaOb.status).toBe(400);
    expect(JSON.stringify(viaOb.body)).toContain('ENTRIES_IDS_DUPLICATE');
    const billAfter = (await api.get(`/bills/${bill.body.id}`)).body;
    expect(Number(billAfter.amount)).toBe(Number(billBefore.amount));
    expect(
      billAfter.entries.map((e: any) => [e.id, Number(e.quantity)]),
    ).toEqual(billBefore.entries.map((e: any) => [e.id, Number(e.quantity)]));

    const expenseBody = (categories: object[]) => ({
      paymentAccountId: 1000,
      paymentDate: today,
      payeeId: vendorId,
      publish: true,
      categories,
    });
    const exp = await api.post(
      '/expenses',
      expenseBody([
        { index: 1, expenseAccountId: FREIGHT_ACCOUNT, amount: 10 },
      ]),
    );
    expect(exp.status).toBe(201);
    const expBefore = (await api.get(`/expenses/${exp.body.id}`)).body;
    const catId = expBefore.categories[0].id;
    const dupCats = expenseBody([
      { id: catId, index: 1, expenseAccountId: FREIGHT_ACCOUNT, amount: 10 },
      { id: catId, index: 2, expenseAccountId: FREIGHT_ACCOUNT, amount: 15 },
    ]);
    for (const url of [
      `/expenses/${exp.body.id}`,
      `/ob/expenses/${exp.body.id}`,
    ]) {
      const res = await api.put(url, dupCats);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('ENTRIES_IDS_DUPLICATE');
    }
    const expAfter = (await api.get(`/expenses/${exp.body.id}`)).body;
    expect(Number(expAfter.total_amount ?? expAfter.amount)).toBe(
      Number(expBefore.total_amount ?? expBefore.amount),
    );
    expect(
      expAfter.categories.map((c: any) => [c.id, Number(c.amount)]),
    ).toEqual(expBefore.categories.map((c: any) => [c.id, Number(c.amount)]));

    // An id of 0 or below is a 400 (validation), not a 500.
    const badId = await api.put(
      `/expenses/${exp.body.id}`,
      expenseBody([
        { id: 0, index: 1, expenseAccountId: FREIGHT_ACCOUNT, amount: 10 },
      ]),
    );
    expect(badId.status).toBe(400);
  });

  it('simultaneous auto-numbered creates both succeed with distinct numbers', async () => {
    const [a, b] = await Promise.all([newPo(), newPo()]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.po_number).not.toBe(b.body.po_number);
  });

  it('parallel bills receiving the last 4 widgets: no deadlock or 500 (AT7)', async () => {
    const po = await getPo(workedPoId);
    const widget = line(po, 'item');
    expect(widget.received_quantity).toBe(6);
    const results = await Promise.all([
      receiveBill([{ purchaseOrderLineId: widget.id, quantity: 4 }]),
      receiveBill([{ purchaseOrderLineId: widget.id, quantity: 4 }]),
    ]);
    // Design AT7: both may succeed. A bill whose wrapper reads the line after the other
    // committed finds it fully received and is refused with exactly PO_LINE_CLOSED.
    results
      .filter((r) => r.status !== 201)
      .forEach((r) => {
        expect(r.status).toBe(400);
        expect(r.body.errors?.[0]?.type).toBe('PO_LINE_CLOSED');
      });
    const ok = results.filter((r) => r.status === 201).length;
    expect(ok).toBeGreaterThanOrEqual(1);
    const after = await getPo(workedPoId);
    expect(line(after, 'item').received_quantity).toBe(6 + 4 * ok);
    expect(after.status).toBe('closed');
  });

  it('a received line cannot drop below received; a PO with receipts cannot be deleted (AT8)', async () => {
    const po = await getPo(workedPoId);
    const res = await api.put(`/ob/purchase-orders/${workedPoId}`, {
      vendorId,
      poDate: today,
      lines: po.lines.map((l: any) => ({
        id: l.id,
        lineType: l.line_type,
        itemId: l.item_id ?? undefined,
        accountId: l.account_id ?? undefined,
        quantity: l.line_type === 'item' ? 2 : l.quantity,
        rate: l.rate,
        amount: l.line_type === 'category' ? l.amount : undefined,
      })),
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('PO_LINE_BELOW_RECEIVED');
    const del = await api.delete(`/ob/purchase-orders/${workedPoId}`);
    expect(del.status).toBe(400);
    expect(JSON.stringify(del.body)).toContain('PO_HAS_RECEIPTS');
  });

  it('a bill for another vendor cannot receive the PO (AT9)', async () => {
    const po = await newPo();
    const res = await receiveBill(
      [{ purchaseOrderLineId: line(po.body, 'item').id }],
      { vendorId: otherVendorId },
    );
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('PO_VENDOR_MISMATCH');
  });

  it('lists the open lines in the Open Purchase Orders report', async () => {
    const po = await newPo();
    const res = await api.get(
      `/ob/reports/open-purchase-orders?vendorId=${vendorId}`,
    );
    expect(res.status).toBe(200);
    const rows = res.body.rows.filter(
      (r: any) => r.purchase_order_id === po.body.id,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      ordered_quantity: 10,
      received_quantity: 0,
      remaining_quantity: 10,
      open_amount: 50,
    });
  });

  it('a role with expense rights but no purchase order rights gets 403 when linking a PO', async () => {
    const role = await api.post('/roles', {
      roleName: `Expenses only ${faker.string.alphanumeric(6)}`,
      roleDescription: 'Expense entry without purchase orders',
      permissions: [
        { subject: 'Expense', ability: 'View', value: true },
        { subject: 'Expense', ability: 'Create', value: true },
        { subject: 'Expense', ability: 'Edit', value: true },
      ],
    });
    expect(role.status).toBe(201);
    const roleId = role.body.data?.id ?? role.body.id;
    const email = faker.internet.email().toLowerCase();
    const invited = await auth(
      request(app.getHttpServer()).patch('/invite'),
    ).send({ email, roleId });
    expect(invited.status).toBe(200);
    const systemKnex = app.get<Knex>(SystemKnexConnection);
    const invite = await systemKnex('user_invites').where({ email }).first();
    const password = 'StrongPassword123!';
    const accepted = await request(app.getHttpServer())
      .post(`/invite/accept/${invite.token}`)
      .send({ firstName: 'Limited', lastName: 'Clerk', password });
    expect(accepted.status).toBeLessThan(300);
    const signin = await request(app.getHttpServer())
      .post('/auth/signin')
      .send({ email, password });
    const clerk = (r: request.Test) =>
      r
        .set('organization-id', orgainzationId)
        .set('Authorization', `Bearer ${signin.body.access_token}`);

    const po = await newPo({
      lines: [{ lineType: 'category', accountId: FREIGHT_ACCOUNT, amount: 15 }],
    });
    const body = {
      paymentAccountId: 1000,
      paymentDate: today,
      payeeId: vendorId,
      publish: true,
      categories: [],
      purchaseOrderLines: [{ purchaseOrderLineId: po.body.lines[0].id }],
    };
    const linked = await clerk(
      request(app.getHttpServer()).post('/ob/expenses'),
    ).send(body);
    expect(linked.status).toBe(403);
    expect((await getPo(po.body.id)).lines[0].received_amount).toBe(0);
    // The same clerk can still save a plain expense through the wrapper.
    const plain = await clerk(
      request(app.getHttpServer()).post('/ob/expenses'),
    ).send({
      ...body,
      purchaseOrderLines: [],
      categories: [
        {
          index: 1,
          expenseAccountId: FREIGHT_ACCOUNT,
          amount: 5,
          description: 'x',
        },
      ],
    });
    expect(plain.status).toBe(201);

    // An expense that already received a PO line (saved by the admin): the clerk may
    // re-save it unchanged, but not drop or change the received line.
    const received = await api.post('/ob/expenses', body);
    expect(received.status).toBe(201);
    const stored = (await api.get(`/expenses/${received.body.id}`)).body;
    const cats = stored.categories.map((c: any) => ({
      index: c.index,
      expenseAccountId: c.expense_account_id,
      amount: c.amount,
      description: c.description,
    }));
    const base = {
      paymentAccountId: 1000,
      paymentDate: today,
      payeeId: vendorId,
      categories: cats,
    };
    const same = await clerk(
      request(app.getHttpServer()).put(`/ob/expenses/${received.body.id}`),
    ).send({ ...base, description: 'memo only' });
    expect(same.status).toBe(200);
    const dropped = await clerk(
      request(app.getHttpServer()).put(`/ob/expenses/${received.body.id}`),
    ).send({
      ...base,
      categories: [
        {
          index: 9,
          expenseAccountId: FREIGHT_ACCOUNT,
          amount: 5,
          description: 'y',
        },
      ],
    });
    expect(dropped.status).toBe(403);
    expect((await getPo(po.body.id)).lines[0].received).toBe(true);

    // Linked PO data is hidden from a role without purchase order (Bill) view rights.
    const adminLinks = await api.get(
      `/ob/expenses/${received.body.id}/purchase-orders`,
    );
    expect(adminLinks.status).toBe(200);
    expect(adminLinks.body.data.length).toBeGreaterThan(0);
    const clerkLinks = await clerk(
      request(app.getHttpServer()).get(
        `/ob/expenses/${received.body.id}/purchase-orders`,
      ),
    );
    expect(clerkLinks.status).toBe(200);
    expect(clerkLinks.body.data).toEqual([]);
  });
});
