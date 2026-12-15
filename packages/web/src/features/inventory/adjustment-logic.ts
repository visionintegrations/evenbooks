/**
 * Rules of the Inventory qty adjustment form (M8 P8, G19): which products and accounts it offers, keeping New qty
 * and Change in qty in sync, validation, and the engine input. Quantities are whole numbers (the engine's quantity
 * columns are integers); unit costs are money strings with at most two decimals.
 */
import type { BelowZeroLine, InventoryAdjustmentInput } from '@/data/inventory-adjustments';
import type { Account, Item } from '@/data/types';
import type { Cents } from '@/lib/money';

export interface AdjRow {
  key: string;
  itemId: string;
  /** Text as typed. */
  newQty: string;
  change: string;
  unitCost: string;
}

let rowSeq = 0;
export function blankAdjRow(): AdjRow {
  return { key: `adj-${++rowSeq}`, itemId: '', newQty: '', change: '', unitCost: '' };
}

/** '' → null; a whole number (optional sign) → the number; anything else → NaN. */
export function parseQty(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  return /^[+-]?\d+$/.test(t) ? Number(t) : Number.NaN;
}

const ok = (n: number | null): n is number => n !== null && Number.isFinite(n);

/** Active inventory products, the only ones an adjustment can move. */
export function inventoryItems(items: Item[]): Item[] {
  return items.filter((i) => i.type === 'inventory' && i.active);
}

const ADJUSTMENT_TYPES = new Set(['cost-of-goods-sold', 'expense', 'other-expense']);

/** Accounts offered as the inventory adjustment account: active cost of goods sold and expense accounts. */
export function adjustmentAccounts(accounts: Account[]): Account[] {
  return accounts.filter((a) => a.active && ADJUSTMENT_TYPES.has(a.accountType));
}

/** "Inventory Shrinkage" when the company has one, else the first cost of goods sold account, else none. */
export function defaultAdjustmentAccount(accounts: Account[]): string {
  const offered = adjustmentAccounts(accounts);
  const shrink = offered.find((a) => a.name.trim().toLowerCase() === 'inventory shrinkage');
  if (shrink) return shrink.id;
  return offered.find((a) => a.accountType === 'cost-of-goods-sold')?.id ?? '';
}

const centsText = (c: Cents | null) => (c === null || c <= 0 ? '' : (c / 100).toFixed(2));

/** A product was chosen: the purchase cost is prefilled and the quantities start again. */
export function pickItem(row: AdjRow, item: Item): AdjRow {
  return {
    ...row,
    itemId: item.id,
    newQty: '',
    change: '',
    unitCost: centsText(item.cost),
  };
}

/** Typing New qty fills Change in qty (new − on hand). */
export function setNewQty(row: AdjRow, text: string, onHand: number): AdjRow {
  const n = parseQty(text);
  if (n === null) return { ...row, newQty: text, change: '' };
  return ok(n) ? { ...row, newQty: text, change: String(n - onHand) } : { ...row, newQty: text };
}

/** Typing Change in qty fills New qty (on hand + change). */
export function setChange(row: AdjRow, text: string, onHand: number): AdjRow {
  const n = parseQty(text);
  if (n === null) return { ...row, change: text, newQty: '' };
  return ok(n) ? { ...row, change: text, newQty: String(onHand + n) } : { ...row, change: text };
}

/** Cents from a unit cost text: null when blank or not a positive amount with at most two decimals. */
export function parseUnitCost(text: string): Cents | null {
  const t = text.trim().replace(/[$,]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const cents = Math.round(Number(t) * 100);
  return cents > 0 ? cents : null;
}

/** Lines that move stock: a product and a change that is not blank or zero. */
const counted = (r: AdjRow) => r.itemId !== '' && r.change.trim() !== '' && parseQty(r.change) !== 0;

export interface AdjustmentProblems {
  errors: Record<string, string>;
  /** By row key. */
  rowErrors: Record<string, string>;
}

export function adjustmentProblems(f: {
  date: string;
  accountId: string;
  rows: AdjRow[];
  items: Item[];
}): AdjustmentProblems {
  const errors: Record<string, string> = {};
  const rowErrors: Record<string, string> = {};
  if (!f.date) errors.date = 'Enter the adjustment date.';
  if (!f.accountId) errors.accountId = 'Choose an inventory adjustment account.';
  const lines = f.rows.filter(counted);
  if (!lines.length) errors.lines = 'Add at least one product with a change in quantity.';
  if (lines.length > 100) errors.lines = 'An adjustment can have at most 100 lines.';

  const seen = new Set<string>();
  for (const r of lines) {
    const item = f.items.find((i) => i.id === r.itemId);
    const change = parseQty(r.change);
    if (seen.has(r.itemId)) {
      rowErrors[r.key] = 'This product is already on another line. Use one line per product.';
      continue;
    }
    seen.add(r.itemId);
    if (!ok(change)) {
      rowErrors[r.key] = 'Enter the change as a whole number.';
      continue;
    }
    const onHand = item?.qtyOnHand ?? 0;
    if (onHand + change < 0) {
      rowErrors[r.key] = `New qty can’t go below zero (${onHand} on hand).`;
      continue;
    }
    if (change > 0 && parseUnitCost(r.unitCost) === null)
      rowErrors[r.key] = 'Enter a unit cost above zero (two decimals at most) for an increase.';
  }
  return { errors, rowErrors };
}

export function toAdjustmentInput(f: {
  date: string;
  accountId: string;
  referenceNo: string;
  memo: string;
  rows: AdjRow[];
}): InventoryAdjustmentInput {
  return {
    date: f.date,
    referenceNo: f.referenceNo.trim(),
    adjustmentAccountId: f.accountId,
    memo: f.memo.trim(),
    lines: f.rows.filter(counted).map((r) => {
      const change = parseQty(r.change) as number;
      return {
        itemId: r.itemId,
        quantityChange: change,
        unitCost: change > 0 ? parseUnitCost(r.unitCost) : null,
      };
    }),
  };
}

/** The engine's below-zero refusal, shown on the lines it names. */
export function belowZeroRowErrors(lines: BelowZeroLine[], rows: AdjRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of lines) {
    const row = rows.find((r) => r.itemId === l.itemId);
    if (!row) continue;
    const dated = l.quantityAvailable !== undefined && l.date && l.quantityAvailable < l.quantityOnHand;
    out[row.key] = dated
      ? `Only ${l.quantityAvailable} can be removed as of ${l.date} (later stock would go below zero): a change of ${l.quantityChange} is too large.`
      : `Only ${l.quantityOnHand} on hand: a change of ${l.quantityChange} would take quantity below zero.`;
  }
  return out;
}

/** Any field typed in? (for the leave-with-edits warning) */
export function adjustmentDirty(f: { referenceNo: string; memo: string; rows: AdjRow[] }): boolean {
  return Boolean(
    f.referenceNo.trim() || f.memo.trim() || f.rows.some((r) => r.itemId || r.change || r.newQty),
  );
}
