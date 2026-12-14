import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/**
 * Evenbooks M7-3c: pure rules for purchase orders and the bill/expense lines that receive
 * them. Money and quantities are handled in integer thousandths ("milli"), never floats.
 */
export const PO_SETTINGS_GROUP = 'ob_purchase_orders';
export const PO_DEFAULT_NEXT_NUMBER = '1001';

export type PoLineType = 'category' | 'item';
export type PoDocumentType = 'bill' | 'expense';

export enum PoError {
  PO_NOT_FOUND = 'PO_NOT_FOUND',
  PO_LINE_NOT_FOUND = 'PO_LINE_NOT_FOUND',
  PO_CLOSED = 'PO_CLOSED',
  PO_LINE_CLOSED = 'PO_LINE_CLOSED',
  PO_VENDOR_MISMATCH = 'PO_VENDOR_MISMATCH',
  PO_CURRENCY_MISMATCH = 'PO_CURRENCY_MISMATCH',
  PO_NUMBER_EXISTS = 'PO_NUMBER_EXISTS',
  PO_NUMBER_REQUIRED = 'PO_NUMBER_REQUIRED',
  PO_LINES_REQUIRED = 'PO_LINES_REQUIRED',
  PO_LINE_INVALID = 'PO_LINE_INVALID',
  PO_HAS_RECEIPTS = 'PO_HAS_RECEIPTS',
  PO_LINE_BELOW_RECEIVED = 'PO_LINE_BELOW_RECEIVED',
  PO_ITEM_NEEDS_BILL = 'PO_ITEM_NEEDS_BILL',
  PO_CHANGED = 'PO_CHANGED',
  PO_VENDOR_NOT_FOUND = 'PO_VENDOR_NOT_FOUND',
  ENTRIES_IDS_NOT_FOUND = 'ENTRIES_IDS_NOT_FOUND',
  ENTRIES_IDS_DUPLICATE = 'ENTRIES_IDS_DUPLICATE',
}

const MESSAGES: Record<PoError, string> = {
  PO_NOT_FOUND: 'The purchase order was not found.',
  PO_LINE_NOT_FOUND: 'The purchase order line was not found.',
  PO_CLOSED: 'The purchase order is closed.',
  PO_LINE_CLOSED: 'The purchase order line is already received or closed.',
  PO_VENDOR_MISMATCH:
    'The purchase order belongs to another vendor, or its vendor cannot change once it has been received.',
  PO_CURRENCY_MISMATCH:
    'The purchase order is in a different currency from this transaction.',
  PO_NUMBER_EXISTS: 'Another purchase order already uses this number.',
  PO_NUMBER_REQUIRED:
    'Enter a purchase order number (automatic numbering is turned off).',
  PO_LINES_REQUIRED: 'A purchase order needs at least one line.',
  PO_LINE_INVALID: 'A purchase order line is incomplete or invalid.',
  PO_HAS_RECEIPTS:
    'Part of this purchase order has been received. Remove it from those bills and expenses first, or close the order instead.',
  PO_LINE_BELOW_RECEIVED:
    'A line cannot drop below what has already been received, and a received line cannot be removed.',
  PO_ITEM_NEEDS_BILL:
    'Inventory items on a purchase order can only be received on a bill.',
  PO_CHANGED:
    'The purchase order changed while this transaction was being saved. Try again.',
  PO_VENDOR_NOT_FOUND: 'Choose a vendor.',
  ENTRIES_IDS_NOT_FOUND:
    'A line on this transaction no longer exists. Reload the transaction and try again.',
  ENTRIES_IDS_DUPLICATE:
    'The same line appears more than once on this transaction. Reload the transaction and try again.',
};

export function poError(type: PoError, payload?: unknown) {
  const status =
    type === PoError.PO_NOT_FOUND
      ? HttpStatus.NOT_FOUND
      : HttpStatus.BAD_REQUEST;
  return new ServiceError(type, MESSAGES[type], payload, status);
}

export const toMilli = (v: unknown): number =>
  Math.round(Number(v || 0) * 1000);
export const fromMilli = (m: number): number => m / 1000;

/** quantity × rate, both in milli, rounded half away from zero to the cent (result in milli). */
export function lineAmountMilli(qtyMilli: number, rateMilli: number): number {
  const n = BigInt(Math.round(qtyMilli)) * BigInt(Math.round(rateMilli));
  const den = 10_000n; // milli×milli = 1e6; to cents = 1e4
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const cents = (abs * 2n + den) / (den * 2n);
  return Number(neg ? -cents : cents) * 10;
}

const isPosInt = (v: unknown) => Number.isInteger(Number(v)) && Number(v) > 0;

// ---------------------------------------------------------------- PO lines

export interface PoLineInput {
  id?: number | null;
  lineType?: string;
  accountId?: number | null;
  itemId?: number | null;
  description?: string | null;
  quantity?: number | null;
  rate?: number | null;
  amount?: number | null;
  billable?: boolean | null;
  billableCustomerId?: number | null;
  trackingCategories?: Array<{ categoryId: number; optionId: number }> | null;
}

export interface NormalisedPoLine {
  id: number | null;
  index: number;
  lineType: PoLineType;
  accountId: number | null;
  itemId: number | null;
  description: string | null;
  quantityMilli: number;
  rateMilli: number;
  amountMilli: number;
  billable: boolean;
  billableCustomerId: number | null;
  trackingCategories: Array<{ categoryId: number; optionId: number }>;
}

export interface PoLineRefs {
  accountIds: Set<number>;
  itemIds: Set<number>;
  customerIds: Set<number>;
}

/**
 * Validates and normalises the lines of a create/edit request. Category lines carry an
 * account and an amount (quantity 1, rate = amount); item lines an item, quantity and rate.
 */
export function normalisePoLines(
  lines: PoLineInput[] | undefined | null,
  refs: PoLineRefs,
): NormalisedPoLine[] {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw poError(PoError.PO_LINES_REQUIRED);
  }
  return lines.map((l, i) => {
    const bad = (reason: string) =>
      poError(PoError.PO_LINE_INVALID, { index: i + 1, reason });
    const lineType = l.lineType ?? (l.itemId ? 'item' : 'category');
    if (lineType !== 'category' && lineType !== 'item') {
      throw bad('line_type');
    }
    const description =
      typeof l.description === 'string' && l.description.trim()
        ? l.description.trim().slice(0, 255)
        : null;
    const billable = Boolean(l.billable);
    const billableCustomerId = billable ? Number(l.billableCustomerId) : null;
    if (billable) {
      if (
        !isPosInt(billableCustomerId) ||
        !refs.customerIds.has(billableCustomerId!)
      ) {
        throw bad('billable_customer_id');
      }
    }
    const trackingCategories = Array.isArray(l.trackingCategories)
      ? l.trackingCategories
          .filter((t) => isPosInt(t?.categoryId) && isPosInt(t?.optionId))
          .map((t) => ({
            categoryId: Number(t.categoryId),
            optionId: Number(t.optionId),
          }))
      : [];
    const id = isPosInt(l.id) ? Number(l.id) : null;
    if (lineType === 'category') {
      const accountId = Number(l.accountId);
      if (!isPosInt(accountId) || !refs.accountIds.has(accountId)) {
        throw bad('account_id');
      }
      const amountMilli =
        l.amount !== undefined && l.amount !== null
          ? toMilli(l.amount)
          : lineAmountMilli(toMilli(l.quantity ?? 1), toMilli(l.rate));
      if (!(amountMilli > 0)) throw bad('amount');
      return {
        id,
        index: i + 1,
        lineType,
        accountId,
        itemId: null,
        description,
        quantityMilli: 1000,
        rateMilli: amountMilli,
        amountMilli,
        billable,
        billableCustomerId,
        trackingCategories,
      };
    }
    const itemId = Number(l.itemId);
    if (!isPosInt(itemId) || !refs.itemIds.has(itemId)) throw bad('item_id');
    const quantityMilli = toMilli(l.quantity ?? 1);
    const rateMilli = toMilli(l.rate);
    if (!(quantityMilli > 0)) throw bad('quantity');
    if (rateMilli < 0) throw bad('rate');
    return {
      id,
      index: i + 1,
      lineType,
      accountId: null,
      itemId,
      description,
      quantityMilli,
      rateMilli,
      amountMilli: lineAmountMilli(quantityMilli, rateMilli),
      billable,
      billableCustomerId,
      trackingCategories,
    };
  });
}

export const poTotalMilli = (lines: Array<{ amountMilli: number }>) =>
  lines.reduce((s, l) => s + l.amountMilli, 0);

// ---------------------------------------------------------------- status

export interface LineState {
  lineType: PoLineType;
  quantityMilli: number;
  amountMilli: number;
  receivedQuantityMilli: number;
  receivedAmountMilli: number;
  closed: boolean;
}

/** Item lines are received by quantity, category lines by amount. Over-receipt counts as received. */
export function lineReceived(l: LineState): boolean {
  return l.lineType === 'item'
    ? l.receivedQuantityMilli >= l.quantityMilli
    : l.receivedAmountMilli >= l.amountMilli;
}

export const lineDone = (l: LineState) => l.closed || lineReceived(l);

/** Remaining quantity (item) or amount (category), never below zero. */
export function lineRemainingMilli(l: LineState): number {
  return l.lineType === 'item'
    ? Math.max(0, l.quantityMilli - l.receivedQuantityMilli)
    : Math.max(0, l.amountMilli - l.receivedAmountMilli);
}

/** A PO is closed when closed by hand or when every line is received or closed. */
export function poStatus(
  closedManually: boolean,
  lines: LineState[],
): 'open' | 'closed' {
  if (closedManually) return 'closed';
  return lines.length > 0 && lines.every(lineDone) ? 'closed' : 'open';
}

export const lineStateFromRow = (l: any): LineState => ({
  lineType: l.lineType,
  quantityMilli: toMilli(l.quantity),
  amountMilli: toMilli(l.amount),
  receivedQuantityMilli: toMilli(l.receivedQuantity),
  receivedAmountMilli: toMilli(l.receivedAmount),
  closed: Boolean(l.closed),
});

// ---------------------------------------------------------------- PO edits

export interface ExistingPoLine extends LineState {
  id: number;
  accountId: number | null;
  itemId: number | null;
  hasReceipts: boolean;
}

/**
 * Checks an edit against what was received: a received line keeps its type and item/account,
 * cannot drop below what was received, and cannot be removed. Unknown ids are rejected.
 */
export function validatePoEdit(
  existing: ExistingPoLine[],
  next: NormalisedPoLine[],
): void {
  const byId = new Map(existing.map((l) => [l.id, l]));
  const kept = new Set<number>();
  next.forEach((n) => {
    if (n.id === null) return;
    const old = byId.get(n.id);
    if (!old) throw poError(PoError.PO_LINE_NOT_FOUND, { id: n.id });
    if (kept.has(n.id)) {
      throw poError(PoError.PO_LINE_INVALID, { id: n.id, reason: 'duplicate' });
    }
    kept.add(n.id);
    if (!old.hasReceipts) return;
    if (
      old.lineType !== n.lineType ||
      (old.itemId ?? null) !== (n.itemId ?? null) ||
      (old.accountId ?? null) !== (n.accountId ?? null)
    ) {
      throw poError(PoError.PO_LINE_INVALID, {
        id: n.id,
        reason: 'received_line_item_or_account',
      });
    }
    const below =
      n.lineType === 'item'
        ? n.quantityMilli < old.receivedQuantityMilli
        : n.amountMilli < old.receivedAmountMilli;
    if (below) throw poError(PoError.PO_LINE_BELOW_RECEIVED, { id: n.id });
  });
  existing.forEach((old) => {
    if (old.hasReceipts && !kept.has(old.id)) {
      throw poError(PoError.PO_LINE_BELOW_RECEIVED, { id: old.id });
    }
  });
}

// ---------------------------------------------------------------- receiving

export interface ReceiveRequest {
  purchaseOrderLineId: number;
  quantity?: number | null;
  amount?: number | null;
}

export interface PoLineForReceipt extends LineState {
  id: number;
  purchaseOrderId: number;
  accountId: number | null;
  itemId: number | null;
  description: string | null;
  rateMilli: number;
  billable: boolean;
  billableCustomerId: number | null;
  trackingCategories: Array<{ categoryId: number; optionId: number }>;
}

export interface PoForReceipt {
  id: number;
  vendorId: number;
  currencyCode: string;
  status: 'open' | 'closed';
}

export interface ReceiveContext {
  documentType: PoDocumentType;
  vendorId: number;
  currencyCode: string;
  /** Inventory item ids among the requested lines' items. */
  inventoryItemIds: Set<number>;
  /** Item id → its cost account (expense: item lines become category lines). */
  itemCostAccounts: Map<number, number | null>;
  /** Item id → name, account id → name, for blank descriptions. */
  itemNames: Map<number, string>;
  accountNames: Map<number, string>;
}

export interface PlannedReceipt {
  purchaseOrderId: number;
  purchaseOrderLineId: number;
  documentLineIndex: number;
  documentItemId: number | null;
  documentAccountId: number | null;
  quantityMilli: number;
  amountMilli: number;
  /** Line signature at read time, re-checked under the lock. */
  signature: { itemId: number | null; accountId: number | null };
}

export interface PlannedDocumentLine {
  /** Engine DTO row (bill entry or expense category), camelCase. */
  row: Record<string, any>;
  receipt: PlannedReceipt;
}

/**
 * Turns "receive these PO lines" into engine bill entries / expense categories, appended
 * after `startIndex`, plus the receipts to write once the document exists.
 */
export function planReceipts(
  requests: ReceiveRequest[],
  pos: Map<number, PoForReceipt>,
  lines: Map<number, PoLineForReceipt>,
  ctx: ReceiveContext,
  startIndex: number,
): PlannedDocumentLine[] {
  const seen = new Set<number>();
  return requests.map((req, i) => {
    const lineId = Number(req?.purchaseOrderLineId);
    const line = lines.get(lineId);
    if (!line) throw poError(PoError.PO_LINE_NOT_FOUND, { id: lineId });
    if (seen.has(lineId)) {
      throw poError(PoError.PO_LINE_INVALID, {
        id: lineId,
        reason: 'duplicate',
      });
    }
    seen.add(lineId);
    const po = pos.get(line.purchaseOrderId);
    if (!po) throw poError(PoError.PO_NOT_FOUND, { id: line.purchaseOrderId });
    if (po.vendorId !== ctx.vendorId) {
      throw poError(PoError.PO_VENDOR_MISMATCH, { id: po.id });
    }
    if (po.currencyCode !== ctx.currencyCode) {
      throw poError(PoError.PO_CURRENCY_MISMATCH, { id: po.id });
    }
    if (po.status !== 'open') throw poError(PoError.PO_CLOSED, { id: po.id });
    if (lineDone(line)) throw poError(PoError.PO_LINE_CLOSED, { id: lineId });

    const index = startIndex + i + 1;
    const common: Record<string, any> = {};
    if (line.billable && line.billableCustomerId) {
      common.billable = true;
      common.billableCustomerId = line.billableCustomerId;
    }
    if (line.trackingCategories.length) {
      common.trackingCategories = line.trackingCategories;
    }
    const signature = { itemId: line.itemId, accountId: line.accountId };

    if (line.lineType === 'item') {
      if (
        req.amount !== undefined &&
        req.amount !== null &&
        (req.quantity === undefined || req.quantity === null)
      ) {
        throw poError(PoError.PO_LINE_INVALID, {
          id: lineId,
          reason: 'item_lines_take_quantity',
        });
      }
      const qtyMilli =
        req.quantity !== undefined && req.quantity !== null
          ? toMilli(req.quantity)
          : lineRemainingMilli(line);
      if (!(qtyMilli > 0)) {
        throw poError(PoError.PO_LINE_INVALID, {
          id: lineId,
          reason: 'quantity',
        });
      }
      const amountMilli = lineAmountMilli(qtyMilli, line.rateMilli);
      const itemId = line.itemId!;
      const description =
        line.description || ctx.itemNames.get(itemId) || undefined;
      if (ctx.documentType === 'bill') {
        return {
          row: {
            ...common,
            index,
            itemId,
            quantity: fromMilli(qtyMilli),
            rate: fromMilli(line.rateMilli),
            ...(description ? { description } : {}),
          },
          receipt: {
            purchaseOrderId: po.id,
            purchaseOrderLineId: lineId,
            documentLineIndex: index,
            documentItemId: itemId,
            documentAccountId: null,
            quantityMilli: qtyMilli,
            amountMilli,
            signature,
          },
        };
      }
      if (ctx.inventoryItemIds.has(itemId)) {
        throw poError(PoError.PO_ITEM_NEEDS_BILL, { id: lineId });
      }
      const costAccountId = ctx.itemCostAccounts.get(itemId) ?? null;
      if (!costAccountId) {
        throw poError(PoError.PO_LINE_INVALID, {
          id: lineId,
          reason: 'item_has_no_cost_account',
        });
      }
      return {
        row: {
          ...common,
          index,
          expenseAccountId: costAccountId,
          amount: fromMilli(amountMilli),
          ...(description ? { description } : {}),
        },
        receipt: {
          purchaseOrderId: po.id,
          purchaseOrderLineId: lineId,
          documentLineIndex: index,
          documentItemId: null,
          documentAccountId: costAccountId,
          quantityMilli: qtyMilli,
          amountMilli,
          signature,
        },
      };
    }

    // Category line.
    if (
      req.quantity !== undefined &&
      req.quantity !== null &&
      (req.amount === undefined || req.amount === null)
    ) {
      throw poError(PoError.PO_LINE_INVALID, {
        id: lineId,
        reason: 'category_lines_take_amount',
      });
    }
    const amountMilli =
      req.amount !== undefined && req.amount !== null
        ? toMilli(req.amount)
        : lineRemainingMilli(line);
    if (!(amountMilli > 0)) {
      throw poError(PoError.PO_LINE_INVALID, { id: lineId, reason: 'amount' });
    }
    const accountId = line.accountId!;
    const description =
      line.description || ctx.accountNames.get(accountId) || 'Purchase order';
    const row =
      ctx.documentType === 'bill'
        ? {
            ...common,
            index,
            costAccountId: accountId,
            quantity: 1,
            rate: fromMilli(amountMilli),
            description,
          }
        : {
            ...common,
            index,
            expenseAccountId: accountId,
            amount: fromMilli(amountMilli),
            description,
          };
    return {
      row,
      receipt: {
        purchaseOrderId: po.id,
        purchaseOrderLineId: lineId,
        documentLineIndex: index,
        documentItemId: null,
        documentAccountId: accountId,
        quantityMilli: 0,
        amountMilli,
        signature,
      },
    };
  });
}

/** Re-checks the planned receipts against the PO rows read under the lock. */
export function validateLockedReceipts(
  planned: PlannedReceipt[],
  pos: Map<
    number,
    { id: number; vendorId: number; closedManuallyAt?: unknown }
  >,
  lines: Map<
    number,
    {
      id: number;
      purchaseOrderId: number;
      itemId: number | null;
      accountId: number | null;
      closed: boolean;
    }
  >,
  vendorId: number,
): void {
  for (const p of planned) {
    const line = lines.get(p.purchaseOrderLineId);
    if (!line || line.purchaseOrderId !== p.purchaseOrderId) {
      throw poError(PoError.PO_LINE_NOT_FOUND, { id: p.purchaseOrderLineId });
    }
    const po = pos.get(p.purchaseOrderId);
    if (!po) throw poError(PoError.PO_NOT_FOUND, { id: p.purchaseOrderId });
    if (Number(po.vendorId) !== Number(vendorId)) {
      throw poError(PoError.PO_VENDOR_MISMATCH, { id: po.id });
    }
    if (po.closedManuallyAt) throw poError(PoError.PO_CLOSED, { id: po.id });
    if (line.closed) throw poError(PoError.PO_LINE_CLOSED, { id: line.id });
    if (
      (line.itemId ?? null) !== (p.signature.itemId ?? null) ||
      (line.accountId ?? null) !== (p.signature.accountId ?? null)
    ) {
      throw poError(PoError.PO_CHANGED, { id: line.id });
    }
  }
}

// ---------------------------------------------------------------- re-matching

export interface StoredReceipt {
  id: number;
  purchaseOrderLineId: number;
  documentLineIndex: number;
  /** The bill entry / expense category id the receipt sits on; null on older rows. */
  documentEntryId?: number | null;
  documentItemId: number | null;
  documentAccountId: number | null;
  quantityMilli: number;
  amountMilli: number;
}

export interface DocumentLine {
  index: number;
  /** The stored entry / category id; null for a line the save adds. */
  entryId?: number | null;
  itemId: number | null;
  /** Bill: cost account (category entries); expense: expense account. */
  accountId: number | null;
  quantityMilli: number;
  amountMilli: number;
}

const positiveId = (v: unknown): number | null =>
  Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null;

export const billDocumentLine = (e: any, i = 0): DocumentLine => {
  const qty = toMilli(e?.quantity ?? 1);
  const rate = toMilli(e?.rate);
  return {
    index: Number(e?.index) || i + 1,
    entryId: positiveId(e?.id),
    itemId: e?.itemId ? Number(e.itemId) : null,
    accountId: e?.costAccountId ? Number(e.costAccountId) : null,
    quantityMilli: qty,
    amountMilli: lineAmountMilli(qty, rate),
  };
};

export const expenseDocumentLine = (c: any, i = 0): DocumentLine => ({
  index: Number(c?.index) || i + 1,
  entryId: positiveId(c?.id),
  itemId: null,
  accountId: c?.expenseAccountId ? Number(c.expenseAccountId) : null,
  quantityMilli: 0,
  amountMilli: toMilli(c?.amount),
});

/** Whether a bill/expense edit body names its lines by id (`entries[].id` / `categories[].id`). */
export const linesCarryIds = (rows: any[] | undefined): boolean =>
  (rows || []).some((r) => positiveId(r?.id) !== null);

/**
 * The ids in an edit body that are not lines of the document being edited (another bill, another
 * expense, or a deleted line). The engine's upsert would refuse or mis-route them, so the save is refused.
 */
export function foreignEntryIds(
  rows: any[] | undefined,
  storedIds: Array<number | string>,
): number[] {
  const own = new Set(storedIds.map(Number));
  return (rows || [])
    .map((r) => positiveId(r?.id))
    .filter((id): id is number => id !== null && !own.has(id));
}

/**
 * The ids named by more than one row of an edit body. The engine's upsert writes one line per id
 * while the document total sums every row, which would post an unbalanced journal, so the save is
 * refused.
 */
export function duplicateEntryIds(rows: any[] | undefined): number[] {
  const seen = new Set<number>();
  const dup = new Set<number>();
  for (const r of rows || []) {
    const id = positiveId(r?.id);
    if (id === null) continue;
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  return [...dup];
}

export interface RematchResult {
  keep: Array<{
    id: number;
    quantityMilli: number;
    amountMilli: number;
    /** The document line the receipt now sits on (may differ from the stored index). */
    documentLineIndex: number;
    /** That line's entry id (null when the line has none yet). */
    documentEntryId: number | null;
  }>;
  remove: number[];
}

/**
 * Re-attaches a document's receipts to its lines after an edit; each line takes one receipt.
 *
 * 1. Identity (`byId`: the save named its lines by entry id). A receipt with a stored entry id
 *    follows that entry, whatever its new quantity/amount, as long as it still has the same item
 *    (item receipts) or account (category receipts). If the entry is gone or its item/account
 *    changed, the receipt is removed. It never moves to another line.
 * 2. Fallback (no ids in the save, e.g. an older client or a plain engine edit, or a receipt row
 *    written before entry ids were stored). A receipt matches only a line with the same item/account
 *    AND the same quantity and amount (category receipts: the same amount): first a line at the
 *    same index, else the first free line in document order. Otherwise it is removed: a receipt
 *    never moves to a line with different figures, so a line that was never received can't
 *    become received.
 * Receipts go in their stored line order.
 */
export function rematchReceipts(
  documentType: PoDocumentType,
  receipts: StoredReceipt[],
  docLines: DocumentLine[],
  byId = false,
): RematchResult {
  const sameKind = (r: StoredReceipt, line: DocumentLine) =>
    r.documentItemId
      ? line.itemId === r.documentItemId
      : !line.itemId &&
        (line.accountId === null || line.accountId === r.documentAccountId);
  const sameFigures = (r: StoredReceipt, line: DocumentLine) =>
    r.documentItemId
      ? line.quantityMilli === r.quantityMilli &&
        line.amountMilli === r.amountMilli
      : line.amountMilli === r.amountMilli;
  const ordered = [...receipts].sort(
    (a, b) => a.documentLineIndex - b.documentLineIndex || a.id - b.id,
  );
  const claimed = new Set<number>();
  const lineOf = new Map<number, DocumentLine>();
  const decided = new Set<number>();

  if (byId) {
    for (const r of ordered) {
      const entryId = positiveId(r.documentEntryId);
      if (entryId === null) continue;
      decided.add(r.id);
      const k = docLines.findIndex(
        (l, j) => !claimed.has(j) && positiveId(l.entryId) === entryId,
      );
      if (k >= 0 && sameKind(r, docLines[k])) {
        claimed.add(k);
        lineOf.set(r.id, docLines[k]);
      }
    }
  }
  const fallbackPasses: Array<(r: StoredReceipt, l: DocumentLine) => boolean> =
    [(r, l) => l.index === r.documentLineIndex, () => true];
  for (const pass of fallbackPasses) {
    for (const r of ordered) {
      if (decided.has(r.id) || lineOf.has(r.id)) continue;
      const k = docLines.findIndex(
        (l, j) =>
          !claimed.has(j) && sameKind(r, l) && sameFigures(r, l) && pass(r, l),
      );
      if (k >= 0) {
        claimed.add(k);
        lineOf.set(r.id, docLines[k]);
      }
    }
  }

  const keep: RematchResult['keep'] = [];
  const remove: number[] = [];
  for (const r of receipts) {
    const line = lineOf.get(r.id);
    if (!line) {
      remove.push(r.id);
      continue;
    }
    const at = {
      id: r.id,
      documentLineIndex: line.index,
      documentEntryId: positiveId(line.entryId),
    };
    if (r.documentItemId) {
      keep.push({
        ...at,
        quantityMilli: line.quantityMilli,
        amountMilli: line.amountMilli,
      });
    } else if (documentType === 'expense' && r.quantityMilli > 0) {
      // An item line received as an expense category: the quantity stays as received.
      keep.push({
        ...at,
        quantityMilli: r.quantityMilli,
        amountMilli: line.amountMilli,
      });
    } else {
      keep.push({ ...at, quantityMilli: 0, amountMilli: line.amountMilli });
    }
  }
  return { keep, remove };
}

/**
 * Whether a receipt counts as received: expenses always post, bills only once open. A draft bill
 * (e.g. pending approval) keeps its receipt rows as links but receives nothing until it is opened.
 */
export function receiptCounts(
  r: { documentType: PoDocumentType; documentId: number },
  openBillIds: Set<number>,
): boolean {
  return r.documentType !== 'bill' || openBillIds.has(Number(r.documentId));
}

/** Sums receipts per line: the only source of a line's received quantity/amount. */
export function sumReceipts(
  receipts: Array<{
    purchaseOrderLineId: number;
    quantity: unknown;
    amount: unknown;
  }>,
): Map<number, { quantityMilli: number; amountMilli: number }> {
  const out = new Map<number, { quantityMilli: number; amountMilli: number }>();
  for (const r of receipts) {
    const cur = out.get(r.purchaseOrderLineId) ?? {
      quantityMilli: 0,
      amountMilli: 0,
    };
    cur.quantityMilli += toMilli(r.quantity);
    cur.amountMilli += toMilli(r.amount);
    out.set(r.purchaseOrderLineId, cur);
  }
  return out;
}

export const parseTracking = (
  v: unknown,
): Array<{ categoryId: number; optionId: number }> => {
  if (!v) return [];
  try {
    const parsed = typeof v === 'string' ? JSON.parse(v) : v;
    return Array.isArray(parsed)
      ? parsed
          .filter((t) => isPosInt(t?.categoryId) && isPosInt(t?.optionId))
          .map((t) => ({
            categoryId: Number(t.categoryId),
            optionId: Number(t.optionId),
          }))
      : [];
  } catch {
    return [];
  }
};
