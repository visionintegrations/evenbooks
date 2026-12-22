/**
 * Category and item grids shared by Expense, Check and Bill (spec 3.0, 3.9-3.11). Pure and in integer cents.
 * Cells stay strings while editing (QuickMath, partial input); the mappers turn them into data-source inputs.
 */
import { isSubCent, lineAmount, parseMoney } from '@/lib/money';
import { evaluateExpression } from '@/lib/quickmath';
import type { CategoryLineInput, ItemLineInput } from '@/data/types';

export interface CategoryRow {
  key: string;
  /** M7-3c: the saved line's engine id (edit only); kept while the row is edited. */
  entryId?: string;
  accountId: string;
  description: string;
  amount: string;
  classId: string;
  /** M7-3b: bill this line on to `customerId`. */
  billable: boolean;
  customerId: string;
}

export interface ItemRow {
  key: string;
  entryId?: string;
  productId: string;
  description: string;
  qty: string;
  rate: string;
  classId: string;
  billable: boolean;
  customerId: string;
}

let seq = 0;
export const newCategoryRow = (): CategoryRow => ({
  key: `c${++seq}`,
  accountId: '',
  description: '',
  amount: '',
  classId: '',
  billable: false,
  customerId: '',
});
export const newItemRow = (): ItemRow => ({
  key: `i${++seq}`,
  productId: '',
  description: '',
  qty: '',
  rate: '',
  classId: '',
  billable: false,
  customerId: '',
});

/** QuickMath cell → number, or null when blank or not a number. */
export function cell(text: string): number | null {
  if (text.trim() === '') return null;
  return evaluateExpression(text);
}

/** A money cell in cents (half away from zero on the third decimal); 0 when blank or invalid. */
export function moneyCents(text: string): number {
  const n = cell(text);
  return n === null ? 0 : (parseMoney(n.toFixed(4)) ?? 0);
}

/** A money cell after Tab/blur: QuickMath evaluated, rounded like `moneyCents` (never `n.toFixed(2)` on a float). */
export function formatMoneyCell(text: string): string {
  return cell(text) === null ? text : (moneyCents(text) / 100).toFixed(2);
}

export const categoryCents = (r: CategoryRow) => moneyCents(r.amount);

/** Qty × rate rounded to the cent per line, like the engine. Qty defaults to 1 when only a rate is given. */
export function itemCents(r: ItemRow): number {
  const rate = cell(r.rate);
  if (rate === null) return 0;
  const qty = cell(r.qty) ?? 1;
  return lineAmount(Number(qty.toFixed(6)), Number((rate * 100).toFixed(6)));
}

/** Qty × rate is a fraction of a cent: the line gets a warning (the engine doesn't round it). */
export function itemSubCent(r: ItemRow): boolean {
  const rate = cell(r.rate);
  if (rate === null) return false;
  const qty = cell(r.qty) ?? 1;
  return isSubCent(Number(qty.toFixed(6)), Number((rate * 100).toFixed(6)));
}

const categoryUsed = (r: CategoryRow) =>
  Boolean(r.accountId || r.description.trim() || r.amount.trim() || r.billable || r.customerId);
const itemUsed = (r: ItemRow) =>
  Boolean(r.productId || r.description.trim() || r.qty.trim() || r.rate.trim() || r.billable || r.customerId);

export interface Totals {
  categories: number;
  items: number;
  total: number;
}

export function purchaseTotals(categories: CategoryRow[], items: ItemRow[] = []): Totals {
  const c = categories.reduce((s, r) => s + categoryCents(r), 0);
  const i = items.reduce((s, r) => s + itemCents(r), 0);
  return { categories: c, items: i, total: c + i };
}

export interface LineProblem {
  field: 'lines';
  message: string;
}

/** Where the engine's line rules differ between documents. */
export interface LineRules {
  /** Bills: the total may be zero (never below it). */
  allowZeroTotal?: boolean;
  /** Purchase orders: no negative lines. */
  noNegatives?: boolean;
  /** Inventory items cannot have a negative quantity or rate. */
  inventory?: (productId: string) => boolean;
  /** The account the document is paid from; a line cannot use it. */
  payAccountId?: string;
}

/**
 * Problems that block saving the grids; empty when valid. A negative line is a discount or a deduction. `extra`: lines added outside the grids (M7-3c purchase
 * order lines being received), which count towards "at least one line" and the total.
 */
export function lineProblems(
  categories: CategoryRow[],
  items: ItemRow[] = [],
  extra: { lines: number; cents: number } = { lines: 0, cents: 0 },
  rules: LineRules = {},
): LineProblem[] {
  const out: LineProblem[] = [];
  const usedCats = categories.filter(categoryUsed);
  const usedItems = items.filter(itemUsed);
  if (usedCats.length + usedItems.length + extra.lines === 0) {
    return [{ field: 'lines', message: 'Add at least one category or item line' }];
  }
  categories.forEach((r, i) => {
    if (!categoryUsed(r)) return;
    if (!r.accountId) out.push({ field: 'lines', message: `Choose a category on category line ${i + 1}` });
    if (r.amount.trim() && cell(r.amount) === null)
      out.push({ field: 'lines', message: `Enter a valid amount on category line ${i + 1}` });
    else if (categoryCents(r) < 0 && rules.noNegatives)
      out.push({ field: 'lines', message: `Category line ${i + 1}: the amount can’t be negative` });
    else if (categoryCents(r) < 0 && r.billable)
      out.push({
        field: 'lines',
        message: `Category line ${i + 1}: a negative line can’t be billed to a customer`,
      });
    if (r.accountId && r.accountId === rules.payAccountId)
      out.push({ field: 'lines', message: `Category line ${i + 1} can’t use the payment account itself` });
    if (r.billable && !r.customerId)
      out.push({ field: 'lines', message: `Choose a customer for billable category line ${i + 1}` });
  });
  items.forEach((r, i) => {
    if (!itemUsed(r)) return;
    if (!r.productId)
      out.push({ field: 'lines', message: `Choose a product or service on item line ${i + 1}` });
    if ((r.qty.trim() && cell(r.qty) === null) || (r.rate.trim() && cell(r.rate) === null))
      out.push({ field: 'lines', message: `Enter a valid quantity and rate on item line ${i + 1}` });
    else {
      const negative = (cell(r.qty) ?? 1) < 0 || (cell(r.rate) ?? 0) < 0 || itemCents(r) < 0;
      if (negative && rules.noNegatives)
        out.push({ field: 'lines', message: `Item line ${i + 1}: the amount can’t be negative` });
      else if (negative && rules.inventory?.(r.productId))
        out.push({
          field: 'lines',
          message: `Item line ${i + 1}: an inventory item can’t have a negative quantity or rate`,
        });
      else if (itemCents(r) < 0 && r.billable)
        out.push({
          field: 'lines',
          message: `Item line ${i + 1}: a negative line can’t be billed to a customer`,
        });
    }
    if (r.billable && !r.customerId)
      out.push({ field: 'lines', message: `Choose a customer for billable item line ${i + 1}` });
  });
  const total = purchaseTotals(categories, items).total + extra.cents;
  if (!out.length && (rules.allowZeroTotal ? total < 0 : total <= 0))
    out.push({
      field: 'lines',
      message: rules.allowZeroTotal
        ? 'The total can’t be below zero. Use a vendor credit instead'
        : 'The total must be more than zero',
    });
  return out;
}

/**
 * Class for a line: the header Class when classes are assigned per transaction, otherwise the line's own.
 * '' (not specified) becomes null.
 */
export function lineClass(
  r: { classId: string },
  headerClassId: string,
  perTransaction: boolean,
): string | null {
  const id = perTransaction ? headerClassId : r.classId;
  return id || null;
}

/** Grid tags: header Class handling and whether the billable columns are on (M7-3b). */
export interface LineTagOptions {
  headerClassId: string;
  perTransaction: boolean;
  /** Billable setting on: send `billable` / `billableCustomerId` (the customer only on billable lines). */
  billable?: boolean;
}

function billableTags(r: { billable: boolean; customerId: string }, on: boolean | undefined) {
  return on ? { billable: r.billable, billableCustomerId: r.billable ? r.customerId || null : null } : {};
}

const entryRef = (r: { entryId?: string }) => (r.entryId ? { entryId: r.entryId } : {});

/**
 * Category rows → lines. `fallbackDescription` fills a blank description (bills: the engine stores a category line
 * as a description-only line and rejects it without a description, so the form passes the account name).
 */
export function toCategoryLines(
  rows: CategoryRow[],
  tags: LineTagOptions = { headerClassId: '', perTransaction: false },
  fallbackDescription?: (accountId: string) => string,
): CategoryLineInput[] {
  return rows
    .filter((r) => r.accountId)
    .map((r) => ({
      ...entryRef(r),
      accountId: r.accountId,
      description: r.description.trim() || fallbackDescription?.(r.accountId) || '',
      amount: categoryCents(r),
      classId: lineClass(r, tags.headerClassId, tags.perTransaction),
      ...billableTags(r, tags.billable),
    }));
}

export function toItemLines(
  rows: ItemRow[],
  tags: LineTagOptions = { headerClassId: '', perTransaction: false },
): ItemLineInput[] {
  return rows
    .filter((r) => r.productId)
    .map((r) => {
      const qty = cell(r.qty) ?? 1;
      const rate = cell(r.rate) ?? 0;
      return {
        ...entryRef(r),
        productId: r.productId,
        description: r.description.trim(),
        qty: Number(qty.toFixed(6)),
        rate: Number(rate.toFixed(6)),
        classId: lineClass(r, tags.headerClassId, tags.perTransaction),
        ...billableTags(r, tags.billable),
      };
    });
}

/** Saved lines → grid rows (plus one blank row to type into, as QBO does). */
export function categoryRowsFrom(lines: CategoryLineInput[]): CategoryRow[] {
  return [
    ...lines.map((l) => ({
      ...newCategoryRow(),
      ...entryRef(l),
      accountId: l.accountId,
      description: l.description,
      amount: (l.amount / 100).toFixed(2),
      classId: l.classId ?? '',
      billable: l.billable ?? false,
      customerId: l.billableCustomerId ?? '',
    })),
    newCategoryRow(),
  ];
}

export function itemRowsFrom(lines: ItemLineInput[]): ItemRow[] {
  const fmt = (n: number) => String(Number(n.toFixed(4)));
  return [
    ...lines.map((l) => ({
      ...newItemRow(),
      ...entryRef(l),
      productId: l.productId,
      description: l.description,
      qty: fmt(l.qty),
      rate: fmt(l.rate),
      classId: l.classId ?? '',
      billable: l.billable ?? false,
      customerId: l.billableCustomerId ?? '',
    })),
    newItemRow(),
  ];
}

/** Header Class shown on a per-transaction form: the class every line shares, else ''. */
export function sharedClass(lines: { classId: string | null }[]): string {
  const ids = new Set(lines.map((l) => l.classId ?? ''));
  return ids.size === 1 ? [...ids][0]! : '';
}
