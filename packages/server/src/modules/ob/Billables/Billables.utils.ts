import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/**
 * Evenbooks M7-3b: pure rules for billable expense lines, charges and markup.
 * Money is handled in integer thousandths ("milli"), never floats.
 */
export type BillableSourceType = 'expense' | 'bill' | 'trip' | 'time';
export type BillableStatus = 'unbilled' | 'billed';

export const BILLABLE_SETTINGS_GROUP = 'ob_billable';
export const BILLABLE_INCOME_ACCOUNT_SLUG = 'ob-billable-expense-income';
export const BILLABLE_INCOME_ACCOUNT_NAME = 'Billable Expense Income';
export const DEFAULT_LINE_DESCRIPTION = 'Billable expense';
export const MARKUP_LINE_DESCRIPTION = 'Markup';

export enum BillableError {
  BILLABLE_DISABLED = 'BILLABLE_DISABLED',
  BILLABLE_CUSTOMER_REQUIRED = 'BILLABLE_CUSTOMER_REQUIRED',
  BILLABLE_INVENTORY_ITEM = 'BILLABLE_INVENTORY_ITEM',
  BILLABLE_NEGATIVE_LINE = 'BILLABLE_NEGATIVE_LINE',
  BILLABLE_LINE_BILLED = 'BILLABLE_LINE_BILLED',
  BILLABLE_CHARGE_NOT_FOUND = 'BILLABLE_CHARGE_NOT_FOUND',
  BILLABLE_CHARGE_NOT_OPEN = 'BILLABLE_CHARGE_NOT_OPEN',
  BILLABLE_CUSTOMER_MISMATCH = 'BILLABLE_CUSTOMER_MISMATCH',
  BILLABLE_CURRENCY_MISMATCH = 'BILLABLE_CURRENCY_MISMATCH',
  BILLABLE_CHARGE_CHANGED = 'BILLABLE_CHARGE_CHANGED',
  BILLABLE_MARKUP_INVALID = 'BILLABLE_MARKUP_INVALID',
  BILLABLE_ACCOUNT_INVALID = 'BILLABLE_ACCOUNT_INVALID',
  BILLABLE_TIME_CHARGE = 'BILLABLE_TIME_CHARGE',
}

const MESSAGES: Record<BillableError, string> = {
  BILLABLE_DISABLED: 'Billable expenses are turned off for this company.',
  BILLABLE_CUSTOMER_REQUIRED: 'A billable line needs an active customer.',
  BILLABLE_INVENTORY_ITEM: 'Inventory items cannot be billed to a customer.',
  BILLABLE_NEGATIVE_LINE: 'A negative line cannot be billed to a customer.',
  BILLABLE_LINE_BILLED:
    'This line is already on an invoice. Void the invoice or remove the line from it first.',
  BILLABLE_CHARGE_NOT_FOUND: 'The billable charge was not found.',
  BILLABLE_CHARGE_NOT_OPEN: 'The billable charge is already on an invoice.',
  BILLABLE_CUSTOMER_MISMATCH:
    'The billable charge belongs to another customer, or the invoice has billable charges and its customer cannot change.',
  BILLABLE_CURRENCY_MISMATCH:
    'The billable charge is in a different currency from the invoice.',
  BILLABLE_CHARGE_CHANGED:
    'The billable charge changed while the invoice was being saved. Try again.',
  BILLABLE_MARKUP_INVALID: 'Markup must be between 0 and 1000 %.',
  BILLABLE_ACCOUNT_INVALID: 'Choose an income account.',
  BILLABLE_TIME_CHARGE:
    'Time is added to an invoice from its time activities, not as a billable charge.',
};

export function billableError(type: BillableError, payload?: unknown) {
  const status =
    type === BillableError.BILLABLE_CHARGE_NOT_FOUND
      ? HttpStatus.NOT_FOUND
      : HttpStatus.BAD_REQUEST;
  return new ServiceError(type, MESSAGES[type], payload, status);
}

/** Account types an invoice line may credit for a billable charge. */
export const BILLABLE_INCOME_ACCOUNT_TYPES = ['income', 'other-income'];

export const isIncomeAccountType = (type: string | null | undefined) =>
  BILLABLE_INCOME_ACCOUNT_TYPES.includes(String(type));

/**
 * M7-3d-c: the account a billed trip credits. The mileage account is used only while it is still an
 * income or other-income account; otherwise (missing, or its type changed) the billable expense
 * income account is used.
 */
export function resolveTripIncomeAccountId(
  own: { id: number; accountType: string } | null | undefined,
  fallbackId: number | null,
): number | null {
  return own && isIncomeAccountType(own.accountType)
    ? Number(own.id)
    : fallbackId;
}

export const toMilli = (v: unknown): number =>
  Math.round(Number(v || 0) * 1000);
export const fromMilli = (m: number): number => m / 1000;

/** a × b / d rounded half away from zero, exact (BigInt). */
export function mulDivRound(a: number, b: number, d: number): number {
  const n = BigInt(Math.round(a)) * BigInt(Math.round(b));
  const den = BigInt(d);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const q = (abs * 2n + den) / (den * 2n);
  return Number(neg ? -q : q);
}

/** Markup (milli) = cost × pct / 100, rounded half up to the cent. pct is in thousandths of a percent. */
export function markupMilli(costMilli: number, pctMilli: number): number {
  // cost(milli) × pct(milli) / 100_000 = markup in milli; / 10 more = cents.
  const cents = mulDivRound(costMilli, pctMilli, 1_000_000);
  return cents * 10;
}

/** Validates a markup percent (0..1000) and returns it in thousandths. */
export function parseMarkupPercent(v: unknown): number {
  const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1000) {
    throw billableError(BillableError.BILLABLE_MARKUP_INVALID, { value: v });
  }
  return Math.round(n * 1000);
}

/**
 * The markup (thousandths of a percent) for a picked charge. M7-3d-c: a trip is priced by the
 * billable mileage rate, so it never takes the default markup and a non-zero markup is refused.
 */
export function chargeMarkupPercent(
  sourceType: string,
  requested: unknown,
  defaultPctMilli: number,
): number {
  const missing = requested == null || requested === '';
  if (sourceType === 'trip') {
    if (missing || parseMarkupPercent(requested) === 0) return 0;
    throw billableError(BillableError.BILLABLE_MARKUP_INVALID, {
      value: requested,
      reason: 'trip',
    });
  }
  return missing ? defaultPctMilli : parseMarkupPercent(requested);
}

export function billEntryCostMilli(e: {
  quantity: number | string;
  rate: number | string;
  discount?: number | string | null;
  discountType?: string | null;
}): number {
  const amount = mulDivRound(toMilli(e.quantity), toMilli(e.rate), 1000);
  const disc =
    e.discountType === 'percentage'
      ? mulDivRound(amount, toMilli(e.discount), 100_000)
      : toMilli(e.discount);
  return amount - disc;
}

export interface SourceLine {
  index: number;
  billable: boolean;
  billableCustomerId: number | null;
  description?: string | null;
  costMilli: number;
  projectId?: number | null;
}

export interface DesiredCharge {
  sourceType: BillableSourceType;
  sourceId: number;
  sourceLineIndex: number;
  customerId: number;
  projectId: number | null;
  description: string | null;
  costAmount: number;
  currencyCode: string;
}

/** The unbilled charges a source should have. Drafts produce none. */
export function desiredCharges(
  source: {
    type: BillableSourceType;
    id: number;
    posted: boolean;
    currencyCode: string;
  },
  lines: SourceLine[],
): DesiredCharge[] {
  if (!source.posted) return [];
  return lines
    .filter((l) => l.billable && l.billableCustomerId && l.costMilli > 0)
    .map((l) => ({
      sourceType: source.type,
      sourceId: source.id,
      sourceLineIndex: Number(l.index),
      customerId: Number(l.billableCustomerId),
      projectId: l.projectId ? Number(l.projectId) : null,
      description: (l.description || '').trim() || null,
      costAmount: fromMilli(l.costMilli),
      currencyCode: source.currencyCode,
    }));
}

export interface ExistingCharge extends DesiredCharge {
  id: number;
  status: BillableStatus | string;
}

const sameCharge = (a: DesiredCharge, b: DesiredCharge) =>
  Number(a.customerId) === Number(b.customerId) &&
  (a.projectId ?? null) === (b.projectId ?? null) &&
  (a.description ?? null) === (b.description ?? null) &&
  toMilli(a.costAmount) === toMilli(b.costAmount) &&
  a.currencyCode === b.currencyCode;

/** Billed rows stay untouched; unbilled rows follow the current lines. */
export function planRebuild(
  existing: ExistingCharge[],
  desired: DesiredCharge[],
) {
  const byIndex = new Map(existing.map((c) => [Number(c.sourceLineIndex), c]));
  const wanted = new Set(desired.map((d) => d.sourceLineIndex));
  const inserts: DesiredCharge[] = [];
  const updates: Array<{ id: number; patch: Partial<DesiredCharge> }> = [];
  for (const d of desired) {
    const cur = byIndex.get(d.sourceLineIndex);
    if (!cur) inserts.push(d);
    else if (cur.status === 'billed') continue;
    else if (!sameCharge(cur, d)) {
      updates.push({
        id: cur.id,
        patch: {
          customerId: d.customerId,
          projectId: d.projectId,
          description: d.description,
          costAmount: d.costAmount,
          currencyCode: d.currencyCode,
        },
      });
    }
  }
  const deleteIds = existing
    .filter(
      (c) => c.status !== 'billed' && !wanted.has(Number(c.sourceLineIndex)),
    )
    .map((c) => c.id);
  return { inserts, updates, deleteIds };
}

export interface LineToValidate {
  index: number;
  billable?: boolean | null;
  billableCustomerId?: number | null;
  itemId?: number | null;
  costMilli?: number;
}

export function validateBillableLines(
  lines: LineToValidate[],
  ctx: {
    enabled: boolean;
    customers: Map<number, { active: boolean; contactService: string }>;
    inventoryItemIds: Set<number>;
    previouslyBillable: Set<number>;
  },
) {
  for (const l of lines) {
    if (!l.billable) continue;
    if (!ctx.enabled && !ctx.previouslyBillable.has(Number(l.index))) {
      throw billableError(BillableError.BILLABLE_DISABLED, { index: l.index });
    }
    const c = l.billableCustomerId
      ? ctx.customers.get(Number(l.billableCustomerId))
      : undefined;
    if (!c || !c.active || c.contactService !== 'customer') {
      throw billableError(BillableError.BILLABLE_CUSTOMER_REQUIRED, {
        index: l.index,
      });
    }
    if (l.itemId && ctx.inventoryItemIds.has(Number(l.itemId))) {
      throw billableError(BillableError.BILLABLE_INVENTORY_ITEM, {
        index: l.index,
      });
    }
    // Charges are never negative, so the line would silently not be billed.
    if ((l.costMilli ?? 0) < 0) {
      throw billableError(BillableError.BILLABLE_NEGATIVE_LINE, {
        index: l.index,
      });
    }
  }
}

export interface ComparableLine {
  index: number;
  billable?: boolean | null;
  billableCustomerId?: number | null;
  costMilli: number;
  accountKey: string;
}

/** The first billed line index that the new lines change or drop, or null. */
export function billedLineViolation(
  billed: Array<{
    sourceLineIndex: number;
    customerId: number;
    costAmount: number | string;
  }>,
  next: ComparableLine[],
  old: ComparableLine[],
): number | null {
  for (const c of billed) {
    const idx = Number(c.sourceLineIndex);
    const n = next.find((l) => Number(l.index) === idx);
    const o = old.find((l) => Number(l.index) === idx);
    if (
      !n ||
      !n.billable ||
      Number(n.billableCustomerId) !== Number(c.customerId) ||
      n.costMilli !== toMilli(c.costAmount) ||
      (o && o.accountKey !== n.accountKey)
    ) {
      return idx;
    }
  }
  return null;
}

export const chargeLineDescription = (description?: string | null) =>
  (description || '').trim() || DEFAULT_LINE_DESCRIPTION;

/** Invoice entries for the charges, appended after `startIndex`. */
export function chargeInvoiceEntries(
  charges: Array<{
    id: number;
    description?: string | null;
    costMilli: number;
    markup: number;
    /** M7-3d-c: a trip charge credits the mileage income account instead. */
    incomeAccountId?: number | null;
  }>,
  startIndex: number,
  accounts: { incomeAccountId: number; markupAccountId: number },
) {
  const split = accounts.markupAccountId !== accounts.incomeAccountId;
  const entries: Array<{
    index: number;
    description: string;
    quantity: number;
    rate: number;
    sellAccountId: number;
  }> = [];
  const links: Array<{
    id: number;
    lineIndex: number;
    markupLineIndex: number | null;
  }> = [];
  let index = startIndex;
  for (const c of charges) {
    index += 1;
    const lineIndex = index;
    const markupLine = split && c.markup !== 0;
    entries.push({
      index: lineIndex,
      description: chargeLineDescription(c.description),
      quantity: 1,
      rate: fromMilli(markupLine ? c.costMilli : c.costMilli + c.markup),
      sellAccountId: c.incomeAccountId || accounts.incomeAccountId,
    });
    let markupLineIndex: number | null = null;
    if (markupLine) {
      index += 1;
      markupLineIndex = index;
      entries.push({
        index,
        description: MARKUP_LINE_DESCRIPTION,
        quantity: 1,
        rate: fromMilli(c.markup),
        sellAccountId: accounts.markupAccountId,
      });
    }
    links.push({ id: c.id, lineIndex, markupLineIndex });
  }
  return { entries, links };
}

export interface InvoiceEntryLike {
  index?: number | null;
  description?: string | null;
  quantity: number | string;
  rate: number | string;
  discount?: number | string | null;
  discountType?: string | null;
}

export const entryAmountMilli = (e: InvoiceEntryLike) => billEntryCostMilli(e);

export interface RematchEntry extends InvoiceEntryLike {
  sellAccountId?: number | string | null;
}

export interface RematchCharge {
  id: number;
  sourceType?: string | null;
  description?: string | null;
  costAmount: number | string;
  invoiceLineIndex?: number | null;
  invoiceMarkupLineIndex?: number | null;
}

/** The accounts the charge's lines were posted to (null = not known, not checked). */
export interface RematchAccounts {
  costAccountId: number | null;
  markupAccountId: number | null;
}

/**
 * Matches linked charges to the invoice's entries after an edit. Each charge claims one cost
 * line (sell account + description + positive amount), preferring its stored index, so a
 * deleted earlier line doesn't release it. Its markup line (if any) is the unclaimed Markup
 * line right after the cost line, else the one at the stored index; a missing markup line only
 * clears the link. Kept charges get markup = their lines' amount - cost and their new indexes.
 * A charge is released only when no cost line matches.
 */
export function rematchCharges(
  linked: RematchCharge[],
  entries: RematchEntry[],
  accountsOf: (c: RematchCharge) => RematchAccounts = () => ({
    costAccountId: null,
    markupAccountId: null,
  }),
) {
  const indexAt = (k: number) => Number(entries[k].index ?? k + 1);
  const claimed = new Set<number>();
  const accountOk = (k: number, account: number | null) =>
    account == null || Number(entries[k].sellAccountId) === Number(account);
  const costOk = (c: RematchCharge, k: number) =>
    k >= 0 &&
    k < entries.length &&
    !claimed.has(k) &&
    (entries[k].description || '').trim() ===
      chargeLineDescription(c.description) &&
    entryAmountMilli(entries[k]) > 0 &&
    accountOk(k, accountsOf(c).costAccountId);
  const markupOk = (c: RematchCharge, k: number) =>
    k >= 0 &&
    k < entries.length &&
    !claimed.has(k) &&
    (entries[k].description || '').trim() === MARKUP_LINE_DESCRIPTION &&
    entryAmountMilli(entries[k]) >= 0 &&
    accountOk(k, accountsOf(c).markupAccountId);
  const positionOf = (i: number | null | undefined) =>
    i == null ? -1 : entries.findIndex((_, k) => indexAt(k) === Number(i));

  // Pass 1: charges whose stored line still matches; pass 2: search the other lines.
  const costAt = new Map<number, number>();
  for (const c of linked) {
    const k = positionOf(c.invoiceLineIndex);
    if (costOk(c, k)) {
      costAt.set(c.id, k);
      claimed.add(k);
    }
  }
  for (const c of linked) {
    if (costAt.has(c.id)) continue;
    const k = entries.findIndex((_, j) => costOk(c, j));
    if (k >= 0) {
      costAt.set(c.id, k);
      claimed.add(k);
    }
  }

  const keep: Array<{
    id: number;
    markupAmount: number;
    lineIndex: number;
    markupLineIndex: number | null;
  }> = [];
  const release: number[] = [];
  for (const c of linked) {
    const k = costAt.get(c.id);
    if (k === undefined) {
      release.push(c.id);
      continue;
    }
    let total = entryAmountMilli(entries[k]);
    let markupLineIndex: number | null = null;
    if (c.invoiceMarkupLineIndex != null) {
      const m = [k + 1, positionOf(c.invoiceMarkupLineIndex)].find((j) =>
        markupOk(c, j),
      );
      if (m !== undefined) {
        claimed.add(m);
        total += entryAmountMilli(entries[m]);
        markupLineIndex = indexAt(m);
      }
    }
    // M7-3d-c: a trip is billed at its cost (the billable mileage rate is the price), so a
    // trip line whose amount was edited is refused, as a markup on a new trip line is.
    if (c.sourceType === 'trip' && total !== toMilli(c.costAmount)) {
      throw billableError(BillableError.BILLABLE_MARKUP_INVALID, {
        value: fromMilli(total - toMilli(c.costAmount)),
        reason: 'trip',
        id: c.id,
      });
    }
    keep.push({
      id: c.id,
      markupAmount: fromMilli(total - toMilli(c.costAmount)),
      lineIndex: indexAt(k),
      markupLineIndex,
    });
  }
  return { keep, release };
}

export interface AccountedEntry {
  id?: number | null;
  index?: number | null;
  itemId?: number | string | null;
  description?: string | null;
  sellAccountId?: number | string | null;
}

/**
 * An invoice line without a product (a billable charge or markup line) that a client sends
 * back without its sell account keeps the account of the saved line it came from. Two passes:
 * first a line with an entry id takes the saved line with that id; then the remaining id-less
 * lines take the remaining saved item-less lines with the same description, in order of
 * appearance (the k-th "Markup" line takes the k-th unused saved "Markup" line). Indexes are
 * ignored, since inserting lines above shifts them. Each saved line is used once; a line with
 * no match stays without an account. The packages/web invoice form, for example, sends only
 * index, product, description, quantity and rate. Lines with a product, or that carry their
 * own account, are left as they are. Returns new entry objects; the input is not changed.
 */
export function keepItemlessLineAccounts<T extends AccountedEntry>(
  entries: T[] | null | undefined,
  saved: AccountedEntry[] | null | undefined,
): T[] {
  const list = Array.isArray(entries) ? entries : [];
  const pool = (saved || []).filter((s) => !s.itemId && s.sellAccountId);
  const used = new Set<AccountedEntry>();
  const text = (e: AccountedEntry) => (e.description || '').trim();
  const needs = (e: T) => !e.itemId && !e.sellAccountId && !!text(e);
  const matches = new Map<number, AccountedEntry>();
  // Pass 1: lines that carry an entry id take that saved line.
  list.forEach((e, k) => {
    if (!needs(e) || e.id == null) return;
    const match = pool.find(
      (s) => !used.has(s) && Number(s.id) === Number(e.id),
    );
    if (!match) return;
    used.add(match);
    matches.set(k, match);
  });
  // Pass 2: id-less lines take unused saved lines by description, in order.
  list.forEach((e, k) => {
    if (!needs(e) || e.id != null) return;
    const match = pool.find((s) => !used.has(s) && text(s) === text(e));
    if (!match) return;
    used.add(match);
    matches.set(k, match);
  });
  return list.map((e, k) => {
    const match = matches.get(k);
    return match ? { ...e, sellAccountId: Number(match.sellAccountId) } : e;
  });
}
