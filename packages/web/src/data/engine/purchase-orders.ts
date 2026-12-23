/**
 * M7-3c purchase orders (`/api/ob/purchase-orders`), the purchase orders a saved bill or expense received, and the
 * receipt lines sent with a bill or expense save (`/api/ob/bills`, `/api/ob/expenses`). Responses arrive camelised.
 */
import { PURCHASE_ORDER_LIST_LIMIT } from '../types';
import { ApiError } from '@/lib/api/errors';
import { bool, centsToNumber, str, toCents } from '@/lib/api/normalize';
import { lineAmount } from '@/lib/money';
import type {
  Dimensions,
  LinkedPurchaseOrder,
  PurchaseOrderDetail,
  PurchaseOrderInput,
  PurchaseOrderLine,
  PurchaseOrderLinkedDocument,
  PurchaseOrderReceipt,
  PurchaseOrderStatus,
} from '../types';
import { dimensions, tagsFrom, trackingFor, type RawTag } from './dimensions';
import { request } from './http';

export interface RawPoLine {
  id: number;
  index?: number;
  lineType: string;
  accountId?: number | null;
  itemId?: number | null;
  description?: string | null;
  quantity?: number | string | null;
  rate?: number | string | null;
  amount?: number | string | null;
  billable?: boolean | number | null;
  billableCustomerId?: number | null;
  trackingCategories?: RawTag[] | null;
  receivedQuantity?: number | string | null;
  receivedAmount?: number | string | null;
  closed?: boolean | number | null;
  received?: boolean | number | null;
  remaining?: number | string | null;
}

export interface RawPurchaseOrder {
  id: number;
  poNumber?: string | null;
  vendorId: number;
  vendorName?: string | null;
  poDate: string;
  shipToCustomerId?: number | null;
  shippingAddress?: string | null;
  shipVia?: string | null;
  vendorMessage?: string | null;
  memo?: string | null;
  currencyCode?: string | null;
  total?: number | string | null;
  status?: string | null;
  closedManually?: boolean | number | null;
  lines?: RawPoLine[];
  linkedDocuments?: {
    documentType: string;
    documentId: number;
    documentNumber?: string | null;
    date?: string | null;
    receivedAmount?: number | string | null;
  }[];
}

const idOrNull = (v: number | null | undefined) => (v ? String(v) : null);
const status = (s: string | null | undefined): PurchaseOrderStatus => (s === 'closed' ? 'closed' : 'open');

export function mapPoLine(r: RawPoLine, dims: Dimensions): PurchaseOrderLine {
  const item = r.lineType === 'item';
  const quantity = Number(r.quantity ?? (item ? 0 : 1));
  const rate = Number(r.rate ?? 0);
  const remaining = Number(r.remaining ?? 0);
  const remainingQty = item ? Math.max(0, remaining) : 0;
  return {
    id: String(r.id),
    index: Number(r.index ?? 0),
    lineType: item ? 'item' : 'category',
    accountId: idOrNull(r.accountId),
    itemId: idOrNull(r.itemId),
    description: str(r.description) ?? '',
    quantity,
    rate,
    amount: toCents(r.amount),
    receivedQuantity: Number(r.receivedQuantity ?? 0),
    receivedAmount: toCents(r.receivedAmount),
    closed: bool(r.closed ?? false),
    received: bool(r.received ?? false),
    remainingQty,
    remainingAmount: item
      ? lineAmount(remainingQty, Number((rate * 100).toFixed(6)))
      : Math.max(0, toCents(remaining)),
    classId: tagsFrom(dims, r.trackingCategories).classId,
    billable: bool(r.billable ?? false),
    billableCustomerId: idOrNull(r.billableCustomerId),
  };
}

export function mapPurchaseOrder(r: RawPurchaseOrder, dims: Dimensions): PurchaseOrderDetail {
  const raw = [...(r.lines ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const location = raw.map((l) => tagsFrom(dims, l.trackingCategories).locationId).find(Boolean) ?? null;
  return {
    id: String(r.id),
    poNumber: str(r.poNumber) ?? '',
    vendorId: String(r.vendorId),
    vendorName: str(r.vendorName) ?? '',
    poDate: String(r.poDate).slice(0, 10),
    total: toCents(r.total),
    status: status(r.status),
    currencyCode: r.currencyCode ?? '',
    shipToCustomerId: idOrNull(r.shipToCustomerId),
    shippingAddress: str(r.shippingAddress) ?? '',
    shipVia: str(r.shipVia) ?? '',
    vendorMessage: str(r.vendorMessage) ?? '',
    memo: str(r.memo) ?? '',
    closedManually: bool(r.closedManually ?? false),
    locationId: location,
    lines: raw.map((l) => mapPoLine(l, dims)),
    linkedDocuments: (r.linkedDocuments ?? []).map((d): PurchaseOrderLinkedDocument => ({
      documentType: d.documentType === 'expense' ? 'expense' : 'bill',
      documentId: String(d.documentId),
      documentNumber: str(d.documentNumber) ?? '',
      date: d.date ? String(d.date).slice(0, 10) : '',
      receivedAmount: toCents(d.receivedAmount),
    })),
  };
}

/** Body for POST/PUT /api/ob/purchase-orders (camelCase; the server camelizes anyway). */
export function purchaseOrderBody(input: PurchaseOrderInput, dims: Dimensions): Record<string, unknown> {
  return {
    vendorId: Number(input.vendorId),
    poDate: input.poDate,
    ...(input.poNumber.trim() ? { poNumber: input.poNumber.trim() } : {}),
    shipToCustomerId: input.shipToCustomerId ? Number(input.shipToCustomerId) : null,
    shippingAddress: input.shippingAddress.trim(),
    shipVia: input.shipVia.trim(),
    vendorMessage: input.vendorMessage.trim(),
    memo: input.memo.trim(),
    lines: input.lines.map((l) => {
      const trackingCategories = trackingFor(dims, l.classId, input.locationId);
      const billable =
        l.billable === undefined
          ? {}
          : {
              billable: l.billable,
              billableCustomerId: l.billable && l.billableCustomerId ? Number(l.billableCustomerId) : null,
            };
      return {
        ...(l.id ? { id: Number(l.id) } : {}),
        lineType: l.lineType,
        ...(l.lineType === 'category'
          ? { accountId: Number(l.accountId), amount: centsToNumber(l.amount ?? 0) }
          : { itemId: Number(l.itemId), quantity: l.quantity ?? 1, rate: l.rate ?? 0 }),
        description: l.description || undefined,
        ...billable,
        ...(trackingCategories ? { trackingCategories } : {}),
      };
    }),
  };
}

/** `purchaseOrderLines` of a bill/expense body: ids as numbers, amounts in currency units. */
export function receiptBody(lines: PurchaseOrderReceipt[]): Record<string, unknown>[] {
  return lines.map((l) => ({
    purchaseOrderLineId: Number(l.purchaseOrderLineId),
    ...(l.quantity !== undefined ? { quantity: l.quantity } : {}),
    ...(l.amount !== undefined ? { amount: centsToNumber(l.amount) } : {}),
  }));
}

// ---- feature detection ------------------------------------------------------------------------------------

let enabledPromise: Promise<boolean> | null = null;

/** False when the engine has no purchase order module (404); any other failure counts as installed. */
export function purchaseOrdersEnabled(): Promise<boolean> {
  enabledPromise ??= request('GET', '/api/ob/purchase-orders', { query: { page: 1, page_size: 1 } })
    .then(() => true)
    .catch((err: unknown) => !(err instanceof ApiError && err.status === 404));
  return enabledPromise;
}

export function resetPurchaseOrdersEnabled(): void {
  enabledPromise = null;
}

// ---- calls ------------------------------------------------------------------------------------------------

export async function listPurchaseOrders(
  opts: { vendorId?: string; status?: PurchaseOrderStatus } = {},
): Promise<PurchaseOrderDetail[]> {
  const [res, dims] = await Promise.all([
    request<{ data: RawPurchaseOrder[] }>('GET', '/api/ob/purchase-orders', {
      query: { vendor_id: opts.vendorId, status: opts.status, page: 1, page_size: PURCHASE_ORDER_LIST_LIMIT },
    }),
    dimensions(),
  ]);
  return (res.data ?? []).map((r) => mapPurchaseOrder(r, dims));
}

export async function getPurchaseOrder(id: string): Promise<PurchaseOrderDetail> {
  const [raw, dims] = await Promise.all([
    request<RawPurchaseOrder>('GET', '/api/ob/purchase-orders/{id}', { path: { id } }),
    dimensions(),
  ]);
  return mapPurchaseOrder(raw, dims);
}

export async function savePurchaseOrder(
  id: string | null,
  input: PurchaseOrderInput,
): Promise<{ id: string; poNumber: string }> {
  const dims = await dimensions();
  const body = purchaseOrderBody(input, dims);
  const saved = id
    ? await request<RawPurchaseOrder>('PUT', '/api/ob/purchase-orders/{id}', { path: { id }, body })
    : await request<RawPurchaseOrder>('POST', '/api/ob/purchase-orders', { body });
  return { id: String(saved.id ?? id), poNumber: str(saved.poNumber) ?? input.poNumber };
}

async function closeOrReopen(
  action: 'close' | 'reopen',
  id: string,
  lineIds?: string[],
): Promise<PurchaseOrderDetail> {
  const [raw, dims] = await Promise.all([
    request<RawPurchaseOrder>(
      'POST',
      action === 'close' ? '/api/ob/purchase-orders/{id}/close' : '/api/ob/purchase-orders/{id}/reopen',
      { path: { id }, body: lineIds?.length ? { lineIds: lineIds.map(Number) } : {} },
    ),
    dimensions(),
  ]);
  return mapPurchaseOrder(raw, dims);
}

export const closePurchaseOrder = (id: string, lineIds?: string[]) => closeOrReopen('close', id, lineIds);
export const reopenPurchaseOrder = (id: string, lineIds?: string[]) => closeOrReopen('reopen', id, lineIds);

export async function deletePurchaseOrder(id: string): Promise<void> {
  await request('DELETE', '/api/ob/purchase-orders/{id}', { path: { id } });
}

/** Purchase orders a saved bill or expense received; none when the engine has no purchase order module. */
export async function linkedPurchaseOrders(
  documentType: 'bill' | 'expense',
  id: string,
): Promise<LinkedPurchaseOrder[]> {
  try {
    const res = await request<{ data: { id: number; poNumber?: string | null; status?: string }[] }>(
      'GET',
      documentType === 'bill'
        ? '/api/ob/bills/{id}/purchase-orders'
        : '/api/ob/expenses/{id}/purchase-orders',
      { path: { id } },
    );
    return (res.data ?? []).map((p) => ({
      id: String(p.id),
      poNumber: str(p.poNumber) ?? '',
      status: status(p.status),
    }));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return [];
    throw err;
  }
}
