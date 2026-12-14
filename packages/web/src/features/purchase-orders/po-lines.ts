/**
 * M7-3c purchase orders: grid rows ↔ order lines for the purchase order form, and the lines picked in the
 * "Add to bill / expense" drawer. Pure, in integer cents.
 */
import type {
  PurchaseOrderDetail,
  PurchaseOrderLine,
  PurchaseOrderLineInput,
  PurchaseOrderReceipt,
} from '@/data/types';
import { formatMoney, lineAmount } from '@/lib/money';
import {
  categoryRowsFrom,
  cell,
  itemRowsFrom,
  moneyCents,
  toCategoryLines,
  toItemLines,
  type CategoryRow,
  type ItemRow,
  type LineTagOptions,
} from '@/features/expenses/purchase-lines';

// ---- purchase order form ------------------------------------------------------------------------------------

export interface PoRows {
  categories: CategoryRow[];
  items: ItemRow[];
  /** Grid row key → saved line (edits send the line id back so receipts stay attached). */
  saved: Record<string, PurchaseOrderLine>;
}

/** Saved lines → the two grids (each with a blank row to type into) and the row → line map. */
export function poRowsFrom(lines: PurchaseOrderLine[]): PoRows {
  const cats = lines.filter((l) => l.lineType === 'category');
  const items = lines.filter((l) => l.lineType === 'item');
  const categories = categoryRowsFrom(
    cats.map((l) => ({
      accountId: l.accountId ?? '',
      description: l.description,
      amount: l.amount,
      classId: l.classId,
      billable: l.billable,
      billableCustomerId: l.billableCustomerId,
    })),
  );
  const itemRows = itemRowsFrom(
    items.map((l) => ({
      productId: l.itemId ?? '',
      description: l.description,
      qty: l.quantity,
      rate: l.rate,
      classId: l.classId,
      billable: l.billable,
      billableCustomerId: l.billableCustomerId,
    })),
  );
  const saved: Record<string, PurchaseOrderLine> = {};
  cats.forEach((l, i) => (saved[categories[i]!.key] = l));
  items.forEach((l, i) => (saved[itemRows[i]!.key] = l));
  return { categories, items: itemRows, saved };
}

/** Grid rows → order lines (category lines first), keeping the ids of saved lines. */
export function toPoLines(
  categories: CategoryRow[],
  items: ItemRow[],
  saved: Record<string, PurchaseOrderLine>,
  tags: LineTagOptions,
): PurchaseOrderLineInput[] {
  const catRows = categories.filter((r) => r.accountId);
  const itemRows = items.filter((r) => r.productId);
  const idOf = (key: string) => (saved[key] ? { id: saved[key].id } : {});
  return [
    ...toCategoryLines(catRows, tags).map((l, i): PurchaseOrderLineInput => ({
      ...idOf(catRows[i]!.key),
      lineType: 'category',
      accountId: l.accountId,
      amount: l.amount,
      description: l.description,
      classId: l.classId,
      ...(l.billable === undefined ? {} : { billable: l.billable, billableCustomerId: l.billableCustomerId }),
    })),
    ...toItemLines(itemRows, tags).map((l, i): PurchaseOrderLineInput => ({
      ...idOf(itemRows[i]!.key),
      lineType: 'item',
      itemId: l.productId,
      quantity: l.qty,
      rate: l.rate,
      description: l.description,
      classId: l.classId,
      ...(l.billable === undefined ? {} : { billable: l.billable, billableCustomerId: l.billableCustomerId }),
    })),
  ];
}

const qtyText = (n: number) => String(Number(n.toFixed(4)));

/** The Received column of a saved line: "Received", "Closed", "2 of 4 received", "$30.00 received" or ''. */
export function receivedLabel(l: PurchaseOrderLine): string {
  if (l.received) return 'Received';
  if (l.closed) return 'Closed';
  if (l.lineType === 'item')
    return l.receivedQuantity > 0 ? `${qtyText(l.receivedQuantity)} of ${qtyText(l.quantity)} received` : '';
  return l.receivedAmount > 0 ? `${formatMoney(l.receivedAmount, { symbol: true })} received` : '';
}

/** Anything received on the order (it can no longer be deleted). */
export const hasReceipts = (po: PurchaseOrderDetail) =>
  po.lines.some((l) => l.receivedQuantity > 0 || l.receivedAmount > 0) || po.linkedDocuments.length > 0;

// ---- "Add to bill / expense" drawer ---------------------------------------------------------------------------

/** A purchase order line picked to receive. `value`: quantity (item lines) or amount (category lines), as typed. */
export interface PickedPoLine {
  poId: string;
  poNumber: string;
  line: PurchaseOrderLine;
  value: string;
}

/** Lines the drawer offers: open and not yet fully received. */
export const openLines = (po: PurchaseOrderDetail) => po.lines.filter((l) => !l.closed && !l.received);

/** What remains on a line, as the drawer's default text. */
export function remainingText(l: PurchaseOrderLine): string {
  return l.lineType === 'item' ? qtyText(l.remainingQty) : (l.remainingAmount / 100).toFixed(2);
}

/** Cents a picked line adds to the bill or expense (quantity × rate on item lines). */
export function pickedCents(p: PickedPoLine): number {
  if (p.line.lineType === 'category') return moneyCents(p.value);
  const qty = cell(p.value) ?? 0;
  return lineAmount(Number(qty.toFixed(6)), Number((p.line.rate * 100).toFixed(6)));
}

export const pickedTotal = (picked: PickedPoLine[]) => picked.reduce((s, p) => s + pickedCents(p), 0);

/** A typed quantity/amount: an error message, or null when it can be received. */
export function pickedValueProblem(line: PurchaseOrderLine, value: string): string | null {
  const n = cell(value);
  if (n === null || !(n > 0))
    return line.lineType === 'item' ? 'Enter a quantity above 0.' : 'Enter an amount above 0.';
  return null;
}

/** Picked lines → the `purchaseOrderLines` sent with the bill or expense. */
export function toReceipts(picked: PickedPoLine[]): PurchaseOrderReceipt[] {
  return picked.map((p) =>
    p.line.lineType === 'item'
      ? { purchaseOrderLineId: p.line.id, quantity: Number((cell(p.value) ?? 0).toFixed(6)) }
      : { purchaseOrderLineId: p.line.id, amount: moneyCents(p.value) },
  );
}

/** Problems that block saving picked lines (shown with the line errors). */
export function pickedProblems(picked: PickedPoLine[]): string[] {
  return picked.flatMap((p) => {
    const problem = pickedValueProblem(p.line, p.value);
    return problem ? [`PO ${p.poNumber}, ${p.line.description || 'line ' + p.line.index}: ${problem}`] : [];
  });
}
