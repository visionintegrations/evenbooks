/**
 * Evenbooks B3: pure rules for delayed charges and delayed credits (non-posting documents
 * pulled onto invoices). Money is handled in integer milli-units (DECIMAL(13,3)).
 * See docs/evenbooks/design/b3-delayed-charges-statements.md.
 */
import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

export type DelayedType = 'charge' | 'credit';
export const DELAYED_TYPES: DelayedType[] = ['charge', 'credit'];
export type DelayedStatus = 'open' | 'closed';

export enum DelayedError {
  DELAYED_TRANSACTION_NOT_FOUND = 'DELAYED_TRANSACTION_NOT_FOUND',
  DELAYED_TRANSACTION_CLOSED = 'DELAYED_TRANSACTION_CLOSED',
  DELAYED_TRANSACTION_NOT_OPEN = 'DELAYED_TRANSACTION_NOT_OPEN',
  DELAYED_TRANSACTION_CUSTOMER_MISMATCH = 'DELAYED_TRANSACTION_CUSTOMER_MISMATCH',
  DELAYED_TRANSACTION_CHANGED = 'DELAYED_TRANSACTION_CHANGED',
  DELAYED_TRANSACTION_DUPLICATE = 'DELAYED_TRANSACTION_DUPLICATE',
  DELAYED_TRANSACTION_NO_EXISTS = 'DELAYED_TRANSACTION_NO_EXISTS',
  DELAYED_LINES_REQUIRED = 'DELAYED_LINES_REQUIRED',
  DELAYED_LINE_INVALID = 'DELAYED_LINE_INVALID',
  DELAYED_CREDIT_INVENTORY_ITEM = 'DELAYED_CREDIT_INVENTORY_ITEM',
  DELAYED_CREDIT_EXCEEDS_INVOICE = 'DELAYED_CREDIT_EXCEEDS_INVOICE',
  CUSTOMER_NOT_FOUND = 'CUSTOMER_NOT_FOUND',
}

const MESSAGES: Record<DelayedError, string> = {
  DELAYED_TRANSACTION_NOT_FOUND: 'The delayed charge or credit was not found.',
  DELAYED_TRANSACTION_CLOSED:
    'The delayed charge or credit is already on an invoice and cannot be changed.',
  DELAYED_TRANSACTION_NOT_OPEN:
    'The delayed charge or credit is already on another invoice.',
  DELAYED_TRANSACTION_CUSTOMER_MISMATCH:
    'The delayed charge or credit belongs to another customer.',
  DELAYED_TRANSACTION_CHANGED:
    'The delayed charge or credit changed while the invoice was being saved. Try again.',
  DELAYED_TRANSACTION_DUPLICATE:
    'A delayed charge or credit is selected more than once.',
  DELAYED_TRANSACTION_NO_EXISTS: 'That number is already used.',
  DELAYED_LINES_REQUIRED: 'Add at least one line.',
  DELAYED_LINE_INVALID:
    'Each line needs a sellable product/service and a quantity and rate above zero.',
  DELAYED_CREDIT_INVENTORY_ITEM:
    'A delayed credit cannot use an inventory item.',
  DELAYED_CREDIT_EXCEEDS_INVOICE:
    'The delayed credits are more than the invoice total.',
  CUSTOMER_NOT_FOUND: 'The customer was not found.',
};

export function delayedError(type: DelayedError, payload?: unknown) {
  const status =
    type === DelayedError.DELAYED_TRANSACTION_NOT_FOUND ||
    type === DelayedError.CUSTOMER_NOT_FOUND
      ? HttpStatus.NOT_FOUND
      : HttpStatus.BAD_REQUEST;
  return new ServiceError(type, MESSAGES[type], payload, status);
}

export const toMilli = (v: unknown): number =>
  Math.round(Number(v || 0) * 1000);
export const fromMilli = (m: number): number => m / 1000;

export interface DelayedLineInput {
  itemId?: number | null;
  description?: string | null;
  quantity: number | string;
  rate: number | string;
}

export interface ItemInfo {
  id: number;
  type: string;
  sellable: boolean;
}

/**
 * Validates the lines of a delayed document and returns them normalised with their amount.
 */
export function normaliseDelayedLines(
  type: DelayedType,
  lines: DelayedLineInput[] | undefined,
  items: Map<number, ItemInfo>,
) {
  if (!lines || lines.length === 0) {
    throw delayedError(DelayedError.DELAYED_LINES_REQUIRED);
  }
  return lines.map((l, i) => {
    const qty = toMilli(l.quantity);
    const rate = toMilli(l.rate);
    const description = (l.description || '').trim() || null;
    if (qty <= 0 || rate <= 0) {
      throw delayedError(DelayedError.DELAYED_LINE_INVALID, { index: i + 1 });
    }
    // A product/service is required: the invoice line takes its income account from it.
    const item = l.itemId ? items.get(Number(l.itemId)) : undefined;
    if (!item || !item.sellable) {
      throw delayedError(DelayedError.DELAYED_LINE_INVALID, { index: i + 1 });
    }
    if (type === 'credit' && item.type === 'inventory') {
      throw delayedError(DelayedError.DELAYED_CREDIT_INVENTORY_ITEM, {
        index: i + 1,
      });
    }
    // amount = qty × rate, rounded to the column scale (3 dp).
    const amount = Math.round((qty * rate) / 1000);
    return {
      index: i + 1,
      itemId: l.itemId ? Number(l.itemId) : null,
      description,
      quantity: fromMilli(qty),
      rate: fromMilli(rate),
      amount: fromMilli(amount),
    };
  });
}

export const linesTotal = (lines: Array<{ amount: number | string }>) =>
  fromMilli(lines.reduce((a, l) => a + toMilli(l.amount), 0));

export interface DelayedDocLike {
  id: number;
  type: DelayedType | string;
  customerId: number;
  status: DelayedStatus | string;
  invoiceId?: number | null;
  lines?: Array<{
    index?: number;
    itemId?: number | null;
    description?: string | null;
    quantity: number | string;
    rate: number | string;
  }>;
}

/**
 * Invoice entries for the given delayed documents, appended after `startIndex`.
 * Charge lines keep their rate; credit lines are negative.
 */
export function delayedInvoiceEntries(
  docs: DelayedDocLike[],
  startIndex: number,
) {
  const entries: Array<{
    index: number;
    itemId?: number;
    description?: string;
    quantity: number;
    rate: number;
  }> = [];
  let index = startIndex;
  for (const doc of docs) {
    const sign = doc.type === 'credit' ? -1 : 1;
    for (const line of [...(doc.lines || [])].sort(
      (a, b) => (a.index ?? 0) - (b.index ?? 0),
    )) {
      index += 1;
      entries.push({
        index,
        ...(line.itemId ? { itemId: Number(line.itemId) } : {}),
        ...(line.description ? { description: line.description } : {}),
        quantity: Number(line.quantity),
        rate: sign * Number(line.rate),
      });
    }
  }
  return entries;
}

/** Signed milli total of invoice entries (quantity × rate − discount ignored: no discount on pulled lines). */
export function entriesTotalMilli(
  entries: Array<{
    quantity: number | string;
    rate: number | string;
    discount?: number | string | null;
    discountType?: string | null;
  }>,
) {
  return entries.reduce((a, e) => {
    const gross = (toMilli(e.quantity) * toMilli(e.rate)) / 1000;
    let discount = 0;
    if (e.discount) {
      discount =
        e.discountType === 'amount'
          ? toMilli(e.discount)
          : (gross * Number(e.discount)) / 100;
    }
    return a + Math.round(gross - discount);
  }, 0);
}

export function validateDelayedForInvoice(
  docs: DelayedDocLike[],
  requestedIds: number[],
  customerId: number,
  invoiceId?: number,
) {
  if (new Set(requestedIds).size !== requestedIds.length) {
    throw delayedError(DelayedError.DELAYED_TRANSACTION_DUPLICATE);
  }
  const byId = new Map(docs.map((d) => [d.id, d]));
  for (const id of requestedIds) {
    const doc = byId.get(id);
    if (!doc) {
      throw delayedError(DelayedError.DELAYED_TRANSACTION_NOT_FOUND, { id });
    }
    if (Number(doc.customerId) !== Number(customerId)) {
      throw delayedError(DelayedError.DELAYED_TRANSACTION_CUSTOMER_MISMATCH, {
        id,
      });
    }
    if (doc.status !== 'open') {
      // Already on this invoice: pulling it again would duplicate its lines.
      throw delayedError(
        invoiceId && Number(doc.invoiceId) === Number(invoiceId)
          ? DelayedError.DELAYED_TRANSACTION_DUPLICATE
          : DelayedError.DELAYED_TRANSACTION_NOT_OPEN,
        { id },
      );
    }
  }
}

const lineKey = (
  line: {
    itemId?: number | null;
    description?: string | null;
  },
  sign: number,
) =>
  `${line.itemId ? `i:${Number(line.itemId)}` : `d:${(line.description || '').trim().toLowerCase()}`}|${sign}`;

/**
 * Decides which linked delayed documents are still on an edited invoice.
 * A document stays linked while every one of its lines matches an unused invoice line with
 * the same item (or description, for item-less lines) and the same sign. Documents are
 * matched oldest first; a document that fails releases the lines it had claimed.
 * @returns ids of the documents that are no longer on the invoice.
 */
export function unmatchedDelayedDocs(
  docs: DelayedDocLike[],
  entries: Array<{
    itemId?: number | null;
    description?: string | null;
    quantity: number | string;
    rate: number | string;
  }>,
): number[] {
  const pool = new Map<string, number>();
  for (const e of entries) {
    const signed = toMilli(e.quantity) * toMilli(e.rate);
    if (signed === 0) continue;
    const key = lineKey(e, signed > 0 ? 1 : -1);
    pool.set(key, (pool.get(key) || 0) + 1);
  }
  const unmatched: number[] = [];
  for (const doc of [...docs].sort((a, b) => a.id - b.id)) {
    const sign = doc.type === 'credit' ? -1 : 1;
    const claimed: string[] = [];
    let ok = true;
    for (const line of doc.lines || []) {
      const key = lineKey(line, sign);
      const left = pool.get(key) || 0;
      if (left <= 0) {
        ok = false;
        break;
      }
      pool.set(key, left - 1);
      claimed.push(key);
    }
    if (!ok) {
      for (const key of claimed) pool.set(key, (pool.get(key) || 0) + 1);
      unmatched.push(doc.id);
    }
  }
  return unmatched;
}

export interface DelayedListFilter {
  customerId?: number;
  type?: DelayedType;
  status?: DelayedStatus | 'all';
  invoiceId?: number;
}

/** Column filters for the delayed charges/credits list (`status=all` or no status means any status). */
export function delayedListWhere(
  query: DelayedListFilter,
): Record<string, unknown> {
  const where: Record<string, unknown> = {};
  if (query.customerId) where.customer_id = query.customerId;
  if (query.type) where.type = query.type;
  if (query.status && query.status !== 'all') where.status = query.status;
  if (query.invoiceId) where.invoice_id = query.invoiceId;
  return where;
}
