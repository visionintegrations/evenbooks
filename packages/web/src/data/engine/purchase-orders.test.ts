import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import type { Dimensions } from '../types';
import { resetCapabilities } from './capabilities';
import { resetDimensions } from './dimensions';
import { engineSource } from './index';
import { mapPurchaseOrder, purchaseOrderBody, receiptBody } from './purchase-orders';
import { mapOpenPurchaseOrders, reportPlan } from './reports';

const NO_DIMS: Dimensions = {
  classes: { enabled: false, categoryId: null, perTransaction: false, options: [] },
  locations: { enabled: false, categoryId: null, label: 'Location', options: [] },
};
const DIMS: Dimensions = {
  classes: { enabled: true, categoryId: '1', perTransaction: false, options: [] },
  locations: { enabled: true, categoryId: '2', label: 'Location', options: [] },
};

/** The server's PO as it arrives on the wire (snake_case). */
const RAW_PO = {
  id: 7,
  po_number: '1001',
  vendor_id: 3,
  vendor_name: 'Sample Vendor',
  po_date: '2026-12-01',
  ship_to_customer_id: null,
  shipping_address: null,
  ship_via: 'Ground',
  vendor_message: 'Thanks',
  memo: null,
  currency_code: 'USD',
  exchange_rate: 1,
  total: 80,
  status: 'open',
  closed_manually: false,
  lines: [
    {
      id: 22,
      index: 2,
      line_type: 'category',
      account_id: 40,
      item_id: null,
      description: 'Freight',
      quantity: 1,
      rate: 30,
      amount: 30,
      billable: false,
      billable_customer_id: null,
      tracking_categories: [{ category_id: 2, option_id: 9 }],
      received_quantity: 0,
      received_amount: 10,
      closed: false,
      received: false,
      remaining: 20,
    },
    {
      id: 21,
      index: 1,
      line_type: 'item',
      account_id: null,
      item_id: 5,
      description: 'Widget',
      quantity: 10,
      rate: 5,
      amount: 50,
      billable: true,
      billable_customer_id: 8,
      tracking_categories: [{ category_id: 1, option_id: 4 }],
      received_quantity: 6,
      received_amount: 30,
      closed: false,
      received: false,
      remaining: 4,
    },
  ],
  linked_documents: [
    {
      document_type: 'bill',
      document_id: 12,
      document_number: 'B-9',
      date: '2026-12-03',
      received_amount: 40,
    },
  ],
};

describe('engine purchase orders (M7-3c)', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    resetDimensions();
    resetCapabilities();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('maps a camelised order: string ids, cents, lines by index, received and remaining', () => {
    const po = mapPurchaseOrder(
      {
        id: 7,
        poNumber: '1001',
        vendorId: 3,
        vendorName: 'Sample Vendor',
        poDate: '2026-12-01T00:00:00.000Z',
        total: '80.00',
        status: 'open',
        lines: [
          {
            id: 22,
            index: 2,
            lineType: 'category',
            accountId: 40,
            amount: 30,
            receivedAmount: 10,
            remaining: 20,
            trackingCategories: [{ categoryId: 2, optionId: 9 }],
          },
          {
            id: 21,
            index: 1,
            lineType: 'item',
            itemId: 5,
            quantity: '10',
            rate: '5',
            amount: 50,
            receivedQuantity: 6,
            receivedAmount: 30,
            remaining: 4,
            billable: 1,
            billableCustomerId: 8,
            trackingCategories: [{ categoryId: 1, optionId: 4 }],
          },
        ],
      },
      DIMS,
    );
    expect(po).toMatchObject({ id: '7', vendorId: '3', poDate: '2026-12-01', total: 8000, locationId: '9' });
    expect(po.lines.map((l) => l.id)).toEqual(['21', '22']);
    expect(po.lines[0]).toMatchObject({
      lineType: 'item',
      itemId: '5',
      quantity: 10,
      rate: 5,
      receivedQuantity: 6,
      remainingQty: 4,
      remainingAmount: 2000,
      classId: '4',
      billable: true,
      billableCustomerId: '8',
    });
    expect(po.lines[1]).toMatchObject({
      lineType: 'category',
      accountId: '40',
      amount: 3000,
      receivedAmount: 1000,
      remainingQty: 0,
      remainingAmount: 2000,
    });
  });

  it('reads an order from snake_case JSON with its linked documents', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/purchase-orders/7' ? { body: RAW_PO } : undefined,
    );
    const po = await engineSource.purchaseOrder('7');
    expect(calls.some((c) => c.path === '/api/ob/purchase-orders/7')).toBe(true);
    expect(po.vendorMessage).toBe('Thanks');
    expect(po.lines[0]!.remainingQty).toBe(4);
    expect(po.linkedDocuments).toEqual([
      {
        documentType: 'bill',
        documentId: '12',
        documentNumber: 'B-9',
        date: '2026-12-03',
        receivedAmount: 4000,
      },
    ]);
  });

  it('lists a vendor’s open orders with snake_case query keys', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/purchase-orders'
        ? { body: { data: [RAW_PO], pagination: { page: 1, page_size: 200, total: 1 } } }
        : undefined,
    );
    const rows = await engineSource.purchaseOrders({ vendorId: '3', status: 'open' });
    const list = calls.find((c) => c.path === '/api/ob/purchase-orders')!;
    expect(list.search).toContain('vendor_id=3');
    expect(list.search).toContain('status=open');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.poNumber).toBe('1001');
  });

  it('builds the save body: camelCase, numbers, line ids kept, blank number left out', () => {
    const body = purchaseOrderBody(
      {
        vendorId: '3',
        poDate: '2026-12-01',
        poNumber: '  ',
        shipToCustomerId: '8',
        shippingAddress: ' 1 Main St ',
        shipVia: 'Ground',
        vendorMessage: '',
        memo: 'm',
        locationId: '9',
        lines: [
          {
            id: '22',
            lineType: 'category',
            accountId: '40',
            amount: 3000,
            description: 'Freight',
            classId: null,
          },
          {
            lineType: 'item',
            itemId: '5',
            quantity: 10,
            rate: 5,
            description: '',
            classId: '4',
            billable: true,
            billableCustomerId: '8',
          },
        ],
      },
      DIMS,
    );
    expect(body).not.toHaveProperty('poNumber');
    expect(body).toMatchObject({ vendorId: 3, shipToCustomerId: 8, shippingAddress: '1 Main St', memo: 'm' });
    expect(body.lines).toEqual([
      {
        id: 22,
        lineType: 'category',
        accountId: 40,
        amount: 30,
        description: 'Freight',
        trackingCategories: [{ categoryId: 2, optionId: 9 }],
      },
      {
        lineType: 'item',
        itemId: 5,
        quantity: 10,
        rate: 5,
        description: undefined,
        billable: true,
        billableCustomerId: 8,
        trackingCategories: [
          { categoryId: 1, optionId: 4 },
          { categoryId: 2, optionId: 9 },
        ],
      },
    ]);
    expect(
      purchaseOrderBody(
        {
          vendorId: '3',
          poDate: '2026-12-01',
          poNumber: 'PO-77',
          shipToCustomerId: null,
          shippingAddress: '',
          shipVia: '',
          vendorMessage: '',
          memo: '',
          locationId: null,
          lines: [],
        },
        NO_DIMS,
      ),
    ).toMatchObject({ poNumber: 'PO-77', shipToCustomerId: null });
  });

  it('creates and edits through POST / PUT and returns the engine’s number', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/ob/purchase-orders' && req.method === 'POST') return { body: { ...RAW_PO, id: 9 } };
      if (path === '/api/ob/purchase-orders/9' && req.method === 'PUT') return { body: { ...RAW_PO, id: 9 } };
      return undefined;
    });
    const input = {
      vendorId: '3',
      poDate: '2026-12-01',
      poNumber: '',
      shipToCustomerId: null,
      shippingAddress: '',
      shipVia: '',
      vendorMessage: '',
      memo: '',
      locationId: null,
      lines: [
        { lineType: 'category' as const, accountId: '40', amount: 100, description: 'x', classId: null },
      ],
    };
    expect(await engineSource.savePurchaseOrder(null, input)).toEqual({ id: '9', poNumber: '1001' });
    expect(await engineSource.savePurchaseOrder('9', input)).toEqual({ id: '9', poNumber: '1001' });
    expect(calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/ob/purchase-orders',
      'PUT /api/ob/purchase-orders/9',
    ]);
  });

  it('closes the whole order or some lines, re-opens, and deletes', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (req.method === 'DELETE') return { body: {} };
      if (path.endsWith('/close') || path.endsWith('/reopen'))
        return { body: { ...RAW_PO, status: path.endsWith('/close') ? 'closed' : 'open' } };
      return undefined;
    });
    expect((await engineSource.closePurchaseOrder('7')).status).toBe('closed');
    await engineSource.closePurchaseOrder('7', ['21']);
    expect((await engineSource.reopenPurchaseOrder('7')).status).toBe('open');
    await engineSource.deletePurchaseOrder('7');
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/api/ob/purchase-orders/7/close', {}],
      ['POST', '/api/ob/purchase-orders/7/close', { lineIds: [21] }],
      ['POST', '/api/ob/purchase-orders/7/reopen', {}],
      ['DELETE', '/api/ob/purchase-orders/7', undefined],
    ]);
  });

  it('feature-detects the module: 404 = off (cached), anything else = on', async () => {
    stubEngine(() => undefined);
    expect(await engineSource.purchaseOrdersEnabled()).toBe(false);
    resetCapabilities();
    stubEngine(() => ({ status: 500, body: { message: 'boom' } }));
    expect(await engineSource.purchaseOrdersEnabled()).toBe(true);
  });

  it('reads the purchase orders a bill received; none without the module', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/bills/12/purchase-orders'
        ? {
            body: {
              data: [
                {
                  id: 7,
                  po_number: '1001',
                  status: 'open',
                  lines: [{ purchase_order_line_id: 21, document_line_index: 2, quantity: 6, amount: 30 }],
                },
              ],
            },
          }
        : undefined,
    );
    expect(await engineSource.linkedPurchaseOrders('bill', '12')).toEqual([
      { id: '7', poNumber: '1001', status: 'open' },
    ]);
    expect(await engineSource.linkedPurchaseOrders('expense', '12')).toEqual([]);
    expect(calls.map((c) => c.path)).toContain('/api/ob/expenses/12/purchase-orders');
  });

  it('sends receipt lines in currency units and only the keys given', () => {
    expect(
      receiptBody([
        { purchaseOrderLineId: '21', quantity: 2 },
        { purchaseOrderLineId: '22', amount: 1250 },
        { purchaseOrderLineId: '23' },
      ]),
    ).toEqual([
      { purchaseOrderLineId: 21, quantity: 2 },
      { purchaseOrderLineId: 22, amount: 12.5 },
      { purchaseOrderLineId: 23 },
    ]);
  });

  it('saves a bill receiving PO lines through /api/ob/bills, and a plain one through /api/bills', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/ob/bills') return { body: { id: 30, purchase_order_line_ids: [21] } };
      if (path === '/api/bills') return { body: { id: 31, bill_number: 'B-2' } };
      return undefined;
    });
    const base = {
      vendorId: '3',
      billDate: '2026-12-02',
      dueDate: '2026-12-31',
      billNo: 'B-1',
      memo: '',
      locationId: null,
      categoryLines: [],
      itemLines: [],
    };
    expect(
      await engineSource.saveBill(null, {
        ...base,
        purchaseOrderLines: [{ purchaseOrderLineId: '21', quantity: 2 }],
      }),
    ).toEqual({ id: '30', billNo: 'B-1' });
    const po = calls.find((c) => c.path === '/api/ob/bills')!;
    expect(po.method).toBe('POST');
    expect(po.body).toMatchObject({
      vendorId: 3,
      billNumber: 'B-1',
      entries: [],
      purchaseOrderLines: [{ purchaseOrderLineId: 21, quantity: 2 }],
    });
    await engineSource.saveBill(null, base);
    const plain = calls.find((c) => c.path === '/api/bills')!;
    expect(plain.body).not.toHaveProperty('purchaseOrderLines');
  });

  it('saves an expense receiving PO lines through PUT /api/ob/expenses/:id', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/ob/expenses/44' ? { body: { id: 44 } } : undefined,
    );
    const r = await engineSource.saveExpense('44', {
      payeeId: '3',
      paymentAccountId: '1',
      paymentDate: '2026-12-02',
      refNo: '',
      memo: '',
      locationId: null,
      lines: [],
      purchaseOrderLines: [{ purchaseOrderLineId: '22', amount: 2000 }],
    });
    expect(r).toEqual({ id: '44' });
    const put = calls.find((c) => c.path === '/api/ob/expenses/44')!;
    expect(put.method).toBe('PUT');
    expect(put.body).toMatchObject({
      categories: [],
      purchaseOrderLines: [{ purchaseOrderLineId: 22, amount: 20 }],
    });
  });
});

describe('Open Purchase Order List report', () => {
  const RAW = {
    rows: [
      {
        purchaseOrderId: 7,
        poNumber: '1001',
        poDate: '2026-12-01',
        vendorId: 3,
        vendorName: 'Sample Vendor',
        lineId: 21,
        lineType: 'item',
        description: 'Widget',
        orderedQuantity: 10,
        receivedQuantity: 6,
        remainingQuantity: 4,
        orderedAmount: 50,
        receivedAmount: 30,
        openAmount: 20,
      },
      {
        purchaseOrderId: 8,
        poNumber: '1002',
        poDate: '2026-12-02',
        vendorId: 4,
        vendorName: 'Other Vendor',
        lineId: 30,
        lineType: 'category',
        description: 'Freight',
        orderedAmount: 30,
        receivedAmount: 0,
        openAmount: 30,
      },
    ],
    total: { openAmount: 50 },
  };

  it('plans the call with snake_case keys and one vendor', () => {
    expect(reportPlan('open-purchase-orders', { from: '2026-12-01', to: '', contactIds: ['3'] })).toEqual({
      kind: 'openPurchaseOrders',
      query: { vendor_id: '3', from_date: '2026-12-01', to_date: undefined },
      vendorIds: ['3'],
    });
    expect(reportPlan('open-purchase-orders', { contactIds: ['3', '4'] })).toMatchObject({
      query: { vendor_id: undefined },
    });
  });

  it('maps rows (quantities on item lines only), links to the order, and totals the open amount', () => {
    const t = mapOpenPurchaseOrders(RAW, 'Open Purchase Order List');
    expect(t.columns.map((c) => c.label)).toEqual([
      'Date',
      'No.',
      'Vendor',
      'Description',
      'Ordered',
      'Received',
      'Remaining',
      'Amount',
      'Open amount',
    ]);
    expect(t.rows[0]).toMatchObject({
      kind: 'data',
      cells: { poNumber: '1001', ordered: 10, received: 6, remaining: 4, openAmount: 20 },
      link: { referenceType: 'PurchaseOrder', referenceId: '7' },
    });
    expect(t.rows[1]!.cells).toMatchObject({ ordered: null, remaining: null, openAmount: 30 });
    expect(t.rows[2]).toMatchObject({ kind: 'grand_total', cells: { openAmount: 50 } });
  });

  it('filters several picked vendors here and re-totals', () => {
    const t = mapOpenPurchaseOrders(RAW, 'x', ['4', '5']);
    expect(t.rows).toHaveLength(2);
    expect(t.rows[1]!.cells.openAmount).toBe(30);
  });

  it('runs against the engine and says so when the module is missing', async () => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    stubEngine(() => undefined);
    const t = await engineSource.report('open-purchase-orders', 'Open Purchase Order List', {});
    expect(t.rows).toEqual([]);
    expect(t.notice).toMatch(/not available/);
    vi.unstubAllGlobals();
    setSession(null);
  });
});
