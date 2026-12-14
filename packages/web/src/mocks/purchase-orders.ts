/**
 * Sample-data purchase orders (M7-3c): kept in memory, never sent anywhere. Fixture text is invented. Receipts are
 * recorded per bill/expense and each line's received figures are recomputed from them, like the engine.
 */
import type { DataSource } from '@/data/source';
import type {
  CategoryLineInput,
  ItemLineInput,
  LinkedPurchaseOrder,
  PurchaseOrderDetail,
  PurchaseOrderLine,
  PurchaseOrderReceipt,
} from '@/data/types';
import { mapOpenPurchaseOrders, type OpenPurchaseOrdersRaw } from '@/data/engine/reports';
import type { ReportTable } from '@/features/reports/report-model';
import { addDays, todayIso } from '@/lib/dates';
import { lineAmount, type Cents } from '@/lib/money';
import { CUSTOMERS } from './fixtures/customers';
import { PURCHASE_PRODUCTS, VENDORS } from './fixtures/purchases';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

/** Expense account a non-inventory item lands on when an expense receives it (sample: Office supplies). */
const ITEM_COST_ACCOUNT = 'exp2';

interface Receipt {
  poId: string;
  lineId: string;
  documentType: 'bill' | 'expense';
  documentId: string;
  documentNumber: string;
  date: string;
  quantity: number;
  amount: Cents;
}

const rateCents = (rate: number) => Number((rate * 100).toFixed(6));

function line(
  id: string,
  index: number,
  over: Partial<PurchaseOrderLine> & Pick<PurchaseOrderLine, 'lineType'>,
): PurchaseOrderLine {
  return {
    id,
    index,
    accountId: null,
    itemId: null,
    description: '',
    quantity: 1,
    rate: 0,
    amount: 0,
    receivedQuantity: 0,
    receivedAmount: 0,
    closed: false,
    received: false,
    remainingQty: 0,
    remainingAmount: 0,
    classId: null,
    billable: false,
    billableCustomerId: null,
    ...over,
  };
}

function seed(): PurchaseOrderDetail[] {
  const chairs = PURCHASE_PRODUCTS[0]!;
  return [
    {
      id: 'po1',
      poNumber: '1001',
      vendorId: 'v01',
      vendorName: VENDORS[0]!.displayName,
      poDate: addDays(todayIso(), -5),
      total: 0,
      status: 'open',
      currencyCode: 'USD',
      shipToCustomerId: null,
      shippingAddress: '',
      shipVia: 'Ground',
      vendorMessage: 'Please deliver to the back entrance.',
      memo: '',
      closedManually: false,
      locationId: null,
      linkedDocuments: [],
      lines: [
        line('pol1', 1, {
          lineType: 'item',
          itemId: chairs.id,
          description: chairs.description,
          quantity: 4,
          rate: chairs.cost / 100,
        }),
        line('pol2', 2, { lineType: 'category', accountId: 'exp2', description: 'Delivery', amount: 4500 }),
      ],
    },
  ].map((po) => recompute(po as PurchaseOrderDetail, []));
}

let orders: PurchaseOrderDetail[] = [];
let receipts: Receipt[] = [];
let nextNumber = 1002;
let seq = 0;
orders = seed();

export function resetPurchaseOrdersMock(): void {
  receipts = [];
  orders = seed();
  nextNumber = 1002;
  seq = 0;
}

/** Line figures and order status from the receipts (never incremented, like the engine). */
function recompute(po: PurchaseOrderDetail, all: Receipt[]): PurchaseOrderDetail {
  const lines = po.lines.map((l) => {
    const mine = all.filter((r) => r.lineId === l.id);
    const amount = l.lineType === 'item' ? lineAmount(l.quantity, rateCents(l.rate)) : l.amount;
    const receivedQuantity = mine.reduce((s, r) => s + r.quantity, 0);
    const receivedAmount = mine.reduce((s, r) => s + r.amount, 0);
    const received = l.lineType === 'item' ? receivedQuantity >= l.quantity : receivedAmount >= amount;
    const remainingQty = l.lineType === 'item' ? Math.max(0, l.quantity - receivedQuantity) : 0;
    return {
      ...l,
      amount,
      receivedQuantity,
      receivedAmount,
      received,
      remainingQty,
      remainingAmount:
        l.lineType === 'item'
          ? lineAmount(remainingQty, rateCents(l.rate))
          : Math.max(0, amount - receivedAmount),
    };
  });
  const done = lines.every((l) => l.received || l.closed);
  const docs = new Map<string, PurchaseOrderDetail['linkedDocuments'][number]>();
  for (const r of all.filter((x) => x.poId === po.id)) {
    const key = `${r.documentType}:${r.documentId}`;
    const cur = docs.get(key);
    docs.set(key, {
      documentType: r.documentType,
      documentId: r.documentId,
      documentNumber: r.documentNumber,
      date: r.date,
      receivedAmount: (cur?.receivedAmount ?? 0) + r.amount,
    });
  }
  return {
    ...po,
    lines,
    total: lines.reduce((s, l) => s + l.amount, 0),
    status: po.closedManually || done ? 'closed' : 'open',
    linkedDocuments: [...docs.values()],
  };
}

const refresh = () => {
  orders = orders.map((po) => recompute(po, receipts));
};

const find = (id: string) => {
  const po = orders.find((x) => x.id === id);
  if (!po) throw new Error('That purchase order no longer exists.');
  return po;
};

/**
 * Records a sample bill's or expense's purchase order receipts and returns the lines to append to it. Receipts of
 * that document are replaced (an edit re-sends them). Expenses get category lines on the item's cost account.
 */
export function receiveMockPoLines(
  documentType: 'bill' | 'expense',
  documentId: string,
  documentNumber: string,
  date: string,
  vendorId: string,
  picked: PurchaseOrderReceipt[],
): { categoryLines: CategoryLineInput[]; itemLines: (ItemLineInput & { amount: Cents })[] } {
  const out = {
    categoryLines: [] as CategoryLineInput[],
    itemLines: [] as (ItemLineInput & { amount: Cents })[],
  };
  const fresh: Receipt[] = [];
  for (const p of picked) {
    const po = orders.find((o) => o.lines.some((l) => l.id === p.purchaseOrderLineId));
    const l = po?.lines.find((x) => x.id === p.purchaseOrderLineId);
    if (!po || !l) throw new Error('A purchase order line you picked no longer exists. Open the list again.');
    if (po.vendorId !== vendorId) throw new Error('That purchase order is for a different vendor.');
    if (po.status === 'closed') throw new Error('That purchase order is closed. Re-open it first.');
    if (l.closed) throw new Error('A purchase order line you picked is closed. Re-open it first.');
    const tags = { classId: l.classId, billable: l.billable, billableCustomerId: l.billableCustomerId };
    if (l.lineType === 'item') {
      const qty = p.quantity ?? l.remainingQty;
      const amount = lineAmount(qty, rateCents(l.rate));
      fresh.push({
        poId: po.id,
        lineId: l.id,
        documentType,
        documentId,
        documentNumber,
        date,
        quantity: qty,
        amount,
      });
      if (documentType === 'bill')
        out.itemLines.push({
          productId: l.itemId ?? '',
          description: l.description,
          qty,
          rate: l.rate,
          amount,
          ...tags,
        });
      else
        out.categoryLines.push({ accountId: ITEM_COST_ACCOUNT, description: l.description, amount, ...tags });
    } else {
      const amount = p.amount ?? l.remainingAmount;
      fresh.push({
        poId: po.id,
        lineId: l.id,
        documentType,
        documentId,
        documentNumber,
        date,
        quantity: 0,
        amount,
      });
      out.categoryLines.push({ accountId: l.accountId ?? '', description: l.description, amount, ...tags });
    }
  }
  // Lines received earlier on this document stay received unless they are picked again.
  const again = (r: Receipt) =>
    r.documentType === documentType &&
    r.documentId === documentId &&
    fresh.some((f) => f.lineId === r.lineId);
  receipts = [...receipts.filter((r) => !again(r)), ...fresh];
  refresh();
  return out;
}

/** Open Purchase Order List for sample sessions. */
export function mockOpenPurchaseOrders(
  title: string,
  params: { from?: string; to?: string; contactIds?: string[] },
): ReportTable {
  const rows: OpenPurchaseOrdersRaw['rows'] = orders
    .filter(
      (po) =>
        po.status === 'open' &&
        (!params.from || po.poDate >= params.from) &&
        (!params.to || po.poDate <= params.to),
    )
    .flatMap((po) =>
      po.lines
        .filter((l) => !l.received && !l.closed)
        .map((l) => ({
          purchaseOrderId: po.id,
          poNumber: po.poNumber,
          poDate: po.poDate,
          vendorId: po.vendorId,
          vendorName: po.vendorName,
          lineId: l.id,
          lineType: l.lineType,
          description: l.description,
          orderedQuantity: l.lineType === 'item' ? l.quantity : null,
          receivedQuantity: l.lineType === 'item' ? l.receivedQuantity : null,
          remainingQuantity: l.lineType === 'item' ? l.remainingQty : null,
          orderedAmount: l.amount / 100,
          receivedAmount: l.receivedAmount / 100,
          openAmount: l.remainingAmount / 100,
          currencyCode: po.currencyCode,
        })),
    );
  const ids = params.contactIds ?? [];
  const filtered = ids.length === 1 ? rows.filter((r) => r.vendorId === ids[0]) : rows;
  const total = filtered.reduce((s, r) => s + Number(r.openAmount), 0);
  return {
    ...mapOpenPurchaseOrders({ rows: filtered, total: { openAmount: Number(total.toFixed(2)) } }, title, ids),
    sample: true,
  };
}

const vendorName = (id: string) => VENDORS.find((v) => v.id === id)?.displayName ?? '';

export const purchaseOrdersMock: Pick<
  DataSource,
  | 'purchaseOrdersEnabled'
  | 'purchaseOrders'
  | 'purchaseOrder'
  | 'savePurchaseOrder'
  | 'closePurchaseOrder'
  | 'reopenPurchaseOrder'
  | 'deletePurchaseOrder'
  | 'linkedPurchaseOrders'
> = {
  purchaseOrdersEnabled: async () => true,
  purchaseOrders: async (opts = {}) =>
    latency(
      orders
        .filter(
          (po) =>
            (!opts.vendorId || po.vendorId === opts.vendorId) && (!opts.status || po.status === opts.status),
        )
        .sort((a, b) => b.poDate.localeCompare(a.poDate) || b.id.localeCompare(a.id)),
    ),
  purchaseOrder: async (id) => latency(find(id)),
  savePurchaseOrder: async (id, input) => {
    if (!input.lines.length) throw new Error('Add at least one category or item line.');
    const typed = input.poNumber.trim();
    if (typed && orders.some((o) => o.poNumber === typed && o.id !== id))
      throw new Error('Another purchase order already uses this number. Pick another, or leave it blank.');
    const old = id ? find(id) : null;
    const poNumber = typed || old?.poNumber || String(nextNumber++);
    const lines = input.lines.map((l, i) => {
      const prev = old?.lines.find((x) => x.id === l.id);
      return line(prev?.id ?? `pol-s${++seq}`, i + 1, {
        lineType: l.lineType,
        accountId: l.lineType === 'category' ? (l.accountId ?? null) : null,
        itemId: l.lineType === 'item' ? (l.itemId ?? null) : null,
        description: l.description,
        quantity: l.lineType === 'item' ? (l.quantity ?? 1) : 1,
        rate: l.lineType === 'item' ? (l.rate ?? 0) : 0,
        amount: l.lineType === 'category' ? (l.amount ?? 0) : 0,
        closed: prev?.closed ?? false,
        classId: l.classId,
        billable: l.billable ?? false,
        billableCustomerId: l.billableCustomerId ?? null,
      });
    });
    const detail: PurchaseOrderDetail = {
      id: old?.id ?? `po-s${++seq}`,
      poNumber,
      vendorId: input.vendorId,
      vendorName:
        vendorName(input.vendorId) || CUSTOMERS.find((c) => c.id === input.vendorId)?.displayName || '',
      poDate: input.poDate,
      total: 0,
      status: 'open',
      currencyCode: 'USD',
      shipToCustomerId: input.shipToCustomerId,
      shippingAddress: input.shippingAddress,
      shipVia: input.shipVia,
      vendorMessage: input.vendorMessage,
      memo: input.memo,
      closedManually: old?.closedManually ?? false,
      locationId: input.locationId,
      lines,
      linkedDocuments: [],
    };
    orders = old ? orders.map((o) => (o.id === old.id ? detail : o)) : [detail, ...orders];
    refresh();
    return latency({ id: detail.id, poNumber });
  },
  closePurchaseOrder: async (id, lineIds) => {
    const po = find(id);
    orders = orders.map((o) =>
      o.id !== po.id
        ? o
        : lineIds?.length
          ? { ...o, lines: o.lines.map((l) => (lineIds.includes(l.id) ? { ...l, closed: true } : l)) }
          : { ...o, closedManually: true },
    );
    refresh();
    return latency(find(id));
  },
  reopenPurchaseOrder: async (id, lineIds) => {
    const po = find(id);
    orders = orders.map((o) =>
      o.id !== po.id
        ? o
        : {
            ...o,
            closedManually: false,
            lines: o.lines.map((l) =>
              !lineIds?.length || lineIds.includes(l.id) ? { ...l, closed: false } : l,
            ),
          },
    );
    refresh();
    return latency(find(id));
  },
  deletePurchaseOrder: async (id) => {
    find(id);
    if (receipts.some((r) => r.poId === id))
      throw new Error(
        'Part of this purchase order is already on a bill or expense, so it can’t be deleted. Close it instead.',
      );
    orders = orders.filter((o) => o.id !== id);
    return latency(undefined);
  },
  linkedPurchaseOrders: async (documentType, id): Promise<LinkedPurchaseOrder[]> => {
    const ids = [
      ...new Set(
        receipts.filter((r) => r.documentType === documentType && r.documentId === id).map((r) => r.poId),
      ),
    ];
    return latency(
      ids.flatMap((poId) => {
        const po = orders.find((o) => o.id === poId);
        return po ? [{ id: po.id, poNumber: po.poNumber, status: po.status }] : [];
      }),
    );
  },
};
