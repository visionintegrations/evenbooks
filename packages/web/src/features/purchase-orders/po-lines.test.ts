import { beforeEach, describe, expect, it } from 'vitest';
import type { PurchaseOrderLine } from '@/data/types';
import { lineProblems, newCategoryRow } from '@/features/expenses/purchase-lines';
import { mockSource, resetMockState } from '@/mocks/api';
import {
  openLines,
  pickedCents,
  pickedProblems,
  pickedTotal,
  poRowsFrom,
  receivedLabel,
  remainingText,
  toPoLines,
  toReceipts,
  type PickedPoLine,
} from './po-lines';

const line = (over: Partial<PurchaseOrderLine>): PurchaseOrderLine => ({
  id: '1',
  index: 1,
  lineType: 'item',
  accountId: null,
  itemId: 'p1',
  description: 'Widget',
  quantity: 10,
  rate: 5,
  amount: 5000,
  receivedQuantity: 0,
  receivedAmount: 0,
  closed: false,
  received: false,
  remainingQty: 10,
  remainingAmount: 5000,
  classId: null,
  billable: false,
  billableCustomerId: null,
  ...over,
});

const ITEM = line({ id: '21', index: 1 });
const CATEGORY = line({
  id: '22',
  index: 2,
  lineType: 'category',
  itemId: null,
  accountId: 'a1',
  description: 'Freight',
  quantity: 1,
  rate: 0,
  amount: 3000,
  remainingQty: 0,
  remainingAmount: 3000,
});

describe('purchase order form lines', () => {
  it('splits saved lines into the two grids and keeps their ids on save', () => {
    const rows = poRowsFrom([ITEM, CATEGORY]);
    expect(rows.categories).toHaveLength(2); // saved line + blank row
    expect(rows.items).toHaveLength(2);
    expect(rows.categories[0]).toMatchObject({ accountId: 'a1', amount: '30.00', description: 'Freight' });
    expect(rows.items[0]).toMatchObject({ productId: 'p1', qty: '10', rate: '5' });
    expect(rows.saved[rows.items[0]!.key]!.id).toBe('21');

    const extra = { ...newCategoryRow(), accountId: 'a2', amount: '12.50' };
    const lines = toPoLines([...rows.categories, extra], rows.items, rows.saved, {
      headerClassId: '',
      perTransaction: false,
    });
    expect(lines).toEqual([
      {
        id: '22',
        lineType: 'category',
        accountId: 'a1',
        amount: 3000,
        description: 'Freight',
        classId: null,
      },
      { lineType: 'category', accountId: 'a2', amount: 1250, description: '', classId: null },
      {
        id: '21',
        lineType: 'item',
        itemId: 'p1',
        quantity: 10,
        rate: 5,
        description: 'Widget',
        classId: null,
      },
    ]);
  });

  it('sends billable fields only when the billable columns are on', () => {
    const rows = poRowsFrom([{ ...CATEGORY, billable: true, billableCustomerId: 'c1' }]);
    const on = toPoLines(rows.categories, rows.items, rows.saved, {
      headerClassId: '',
      perTransaction: false,
      billable: true,
    });
    expect(on[0]).toMatchObject({ billable: true, billableCustomerId: 'c1' });
    const off = toPoLines(rows.categories, rows.items, rows.saved, {
      headerClassId: '',
      perTransaction: false,
    });
    expect(off[0]).not.toHaveProperty('billable');
  });

  it('labels what has been received on each line', () => {
    expect(receivedLabel(ITEM)).toBe('');
    expect(receivedLabel({ ...ITEM, receivedQuantity: 6 })).toBe('6 of 10 received');
    expect(receivedLabel({ ...CATEGORY, receivedAmount: 1000 })).toBe('$10.00 received');
    expect(receivedLabel({ ...ITEM, received: true, receivedQuantity: 10 })).toBe('Received');
    expect(receivedLabel({ ...ITEM, closed: true })).toBe('Closed');
  });
});

describe('picked purchase order lines', () => {
  const picked: PickedPoLine[] = [
    { poId: '7', poNumber: '1001', line: ITEM, value: '4' },
    { poId: '7', poNumber: '1001', line: CATEGORY, value: '30' },
  ];

  it('defaults to what remains and offers only open lines', () => {
    expect(remainingText({ ...ITEM, remainingQty: 4 })).toBe('4');
    expect(remainingText({ ...CATEGORY, remainingAmount: 2050 })).toBe('20.50');
    const po = { lines: [ITEM, { ...CATEGORY, received: true }, line({ id: '23', closed: true })] };
    expect(openLines(po as never).map((l) => l.id)).toEqual(['21']);
  });

  it('adds quantity × rate for item lines and the amount for category lines', () => {
    expect(pickedCents(picked[0]!)).toBe(2000);
    expect(pickedCents(picked[1]!)).toBe(3000);
    expect(pickedTotal(picked)).toBe(5000);
  });

  it('becomes purchaseOrderLines: quantity on item lines, cents on category lines', () => {
    expect(toReceipts(picked)).toEqual([
      { purchaseOrderLineId: '21', quantity: 4 },
      { purchaseOrderLineId: '22', amount: 3000 },
    ]);
  });

  it('rejects zero, negative or unreadable values', () => {
    expect(pickedProblems(picked)).toEqual([]);
    expect(pickedProblems([{ ...picked[0]!, value: '0' }])).toEqual([
      'PO 1001, Widget: Enter a quantity above 0.',
    ]);
    expect(pickedProblems([{ ...picked[1]!, value: 'abc' }])).toEqual([
      'PO 1001, Freight: Enter an amount above 0.',
    ]);
  });

  it('counts towards "at least one line" and the total of an otherwise empty form', () => {
    expect(lineProblems([newCategoryRow()])).toHaveLength(1);
    expect(lineProblems([newCategoryRow()], [], { lines: 1, cents: 2000 })).toEqual([]);
    expect(lineProblems([newCategoryRow()], [], { lines: 1, cents: 0 })[0]!.message).toMatch(
      /more than zero/,
    );
  });
});

describe('sample data: receiving a purchase order on a bill', () => {
  beforeEach(() => resetMockState());

  it('partly receives the item line, keeps the order open and lists what remains', async () => {
    const [po] = await mockSource.purchaseOrders({ vendorId: 'v01', status: 'open' });
    expect(po).toBeDefined();
    const item = po!.lines.find((l) => l.lineType === 'item')!;
    const category = po!.lines.find((l) => l.lineType === 'category')!;
    const saved = await mockSource.saveBill(null, {
      vendorId: 'v01',
      billDate: po!.poDate,
      dueDate: po!.poDate,
      billNo: 'S-1',
      memo: '',
      locationId: null,
      categoryLines: [],
      itemLines: [],
      purchaseOrderLines: [
        { purchaseOrderLineId: item.id, quantity: 1 },
        { purchaseOrderLineId: category.id },
      ],
    });
    const bill = await mockSource.bill(saved.id);
    expect(bill.itemLines).toHaveLength(1);
    expect(bill.categoryLines).toHaveLength(1);
    expect(bill.total).toBe(item.rate * 100 + category.amount);

    const after = await mockSource.purchaseOrder(po!.id);
    expect(after.status).toBe('open');
    expect(after.lines.find((l) => l.id === item.id)).toMatchObject({ receivedQuantity: 1, received: false });
    expect(after.lines.find((l) => l.id === category.id)!.received).toBe(true);
    expect(after.linkedDocuments).toHaveLength(1);
    expect(await mockSource.linkedPurchaseOrders('bill', saved.id)).toEqual([
      { id: po!.id, poNumber: po!.poNumber, status: 'open' },
    ]);
    await expect(mockSource.deletePurchaseOrder(po!.id)).rejects.toThrow(/can’t be deleted/);

    const report = await mockSource.report('open-purchase-orders', 'Open Purchase Order List', {});
    const data = report.rows.filter((r) => r.kind === 'data');
    expect(data).toHaveLength(1);
    expect(data[0]!.cells).toMatchObject({ remaining: item.quantity - 1 });
  });

  it('numbers new orders automatically and rejects a duplicate typed number', async () => {
    const input = {
      vendorId: 'v02',
      poDate: '2026-12-01',
      poNumber: '',
      shipToCustomerId: null,
      shippingAddress: '',
      shipVia: '',
      vendorMessage: '',
      memo: '',
      locationId: null,
      lines: [
        { lineType: 'category' as const, accountId: 'exp2', amount: 1000, description: 'x', classId: null },
      ],
    };
    expect((await mockSource.savePurchaseOrder(null, input)).poNumber).toBe('1002');
    await expect(mockSource.savePurchaseOrder(null, { ...input, poNumber: '1001' })).rejects.toThrow(
      /already uses this number/,
    );
  });
});
