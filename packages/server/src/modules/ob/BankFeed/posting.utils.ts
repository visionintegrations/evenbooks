/**
 * Evenbooks C1: pure rules for bank-feed postings (add / split / transfer / service charge / interest),
 * rule splits and feed status. Money in integer milli-units. See docs/evenbooks/design/c1-bank-feed.md.
 */
import type {
  ILedgerEntry,
  ILedgerTrackingCategory,
} from '@/modules/Ledger/types/Ledger.types';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { fromMilli, toMilli } from './money';

export const BANK_FEED_POSTING_REFERENCE = 'BankFeedPosting';
export const VOID_NOTE = 'Voided';
/** Reversal rows get index + 1000 so (reference, index) keys stay unique for the reconcile screen. */
export const VOID_INDEX_OFFSET = 1000;

export type PostingKind =
  | 'expense'
  | 'deposit'
  | 'transfer'
  | 'service_charge'
  | 'interest_earned';

export interface PostingHeader {
  id: number;
  bankAccountId: number;
  direction: 'in' | 'out';
  date: any;
  amount: number | string;
  currencyCode: string;
  payeeId?: number | null;
  referenceNo?: string | null;
  memo?: string | null;
  userId?: number | null;
}

export interface PostingLineRow {
  index: number;
  accountId: number;
  /** Positive = the side opposite the bank (debit for money out, credit for money in). */
  amount: number | string;
  description?: string | null;
  trackingCategories?: ILedgerTrackingCategory[];
}

/**
 * Money out: Cr bank (total), Dr each line. Money in: Dr bank, Cr each line. A negative line posts on
 * the bank's side. General basis rows (cash and accrual reports).
 */
export function buildPostingEntries(
  header: PostingHeader,
  lines: PostingLineRow[],
  accountNormals: Record<number, string>,
): ILedgerEntry[] {
  const total = toMilli(header.amount);
  const linesTotal = lines.reduce((a, l) => a + toMilli(l.amount), 0);
  if (total <= 0 || linesTotal !== total || lines.length === 0) {
    throw bankFeedError(BankFeedError.BANK_FEED_POSTING_UNBALANCED);
  }
  const out = header.direction === 'out';
  const common = {
    currencyCode: header.currencyCode,
    exchangeRate: 1,
    date: header.date,
    transactionType: BANK_FEED_POSTING_REFERENCE,
    transactionId: header.id,
    transactionNumber: header.referenceNo || undefined,
    referenceNumber: header.referenceNo || undefined,
    userId: header.userId ?? undefined,
  };
  const normal = (id: number) => accountNormals[id] || 'debit';
  const side = (milli: number, bankSide: boolean) => {
    // bankSide=true: the bank's own side (credit for money out, debit for money in).
    const debitSide = out ? !bankSide : bankSide;
    const abs = fromMilli(Math.abs(milli));
    const flip = milli < 0;
    return debitSide !== flip
      ? { debit: abs, credit: 0 }
      : { debit: 0, credit: abs };
  };
  const entries: ILedgerEntry[] = [
    {
      ...common,
      ...side(total, true),
      accountId: header.bankAccountId,
      accountNormal: normal(header.bankAccountId),
      note: header.memo || undefined,
      index: 1,
    } as ILedgerEntry,
  ];
  lines.forEach((line, i) => {
    entries.push({
      ...common,
      ...side(toMilli(line.amount), false),
      accountId: line.accountId,
      accountNormal: normal(line.accountId),
      contactId: header.payeeId ?? undefined,
      note: line.description || header.memo || undefined,
      trackingCategories: line.trackingCategories?.length
        ? line.trackingCategories
        : undefined,
      index: i + 2,
    } as ILedgerEntry);
  });
  if (!isBalanced(entries)) {
    throw bankFeedError(BankFeedError.BANK_FEED_POSTING_UNBALANCED);
  }
  return entries;
}

/** Reversing rows for undo/void: sides swapped, note `Voided`, index shifted. Originals are kept. */
export function reversePostingEntries(entries: ILedgerEntry[]): ILedgerEntry[] {
  return entries.map((e) => ({
    ...e,
    debit: e.credit,
    credit: e.debit,
    note: VOID_NOTE,
    index: e.index + VOID_INDEX_OFFSET,
  }));
}

export function isBalanced(
  entries: Array<{ debit: unknown; credit: unknown }>,
): boolean {
  const d = entries.reduce((a, e) => a + toMilli(e.debit), 0);
  const c = entries.reduce((a, e) => a + toMilli(e.credit), 0);
  return d === c;
}

export interface PostingLineInput {
  accountId: number;
  amount?: number | string | null;
  description?: string | null;
  classId?: number | null;
  locationId?: number | null;
}

export interface ResolvedLine {
  accountId: number;
  amountMilli: number;
  description: string | null;
  classId: number | null;
  locationId: number | null;
}

/**
 * Add (one category: the whole amount) or split (lines that must sum to the bank amount exactly).
 * `amountMilli` is the absolute bank amount.
 */
export function resolvePostingLines(
  input: {
    accountId?: number | null;
    classId?: number | null;
    locationId?: number | null;
    memo?: string | null;
    lines?: PostingLineInput[] | null;
  },
  amountMilli: number,
): ResolvedLine[] {
  if (!input.lines) {
    if (!input.accountId) {
      throw bankFeedError(BankFeedError.BANK_FEED_SPLIT_LINE_INVALID);
    }
    return [
      {
        accountId: input.accountId,
        amountMilli,
        description: null,
        classId: input.classId ?? null,
        locationId: input.locationId ?? null,
      },
    ];
  }
  const lines = input.lines.map((l) => ({
    accountId: l.accountId,
    amountMilli: toMilli(l.amount),
    description: l.description ?? null,
    classId: l.classId ?? input.classId ?? null,
    locationId: l.locationId ?? input.locationId ?? null,
  }));
  if (
    lines.length === 0 ||
    lines.some((l) => !l.accountId || l.amountMilli === 0)
  ) {
    throw bankFeedError(BankFeedError.BANK_FEED_SPLIT_LINE_INVALID);
  }
  const total = lines.reduce((a, l) => a + l.amountMilli, 0);
  if (total !== amountMilli) {
    throw bankFeedError(BankFeedError.BANK_FEED_SPLIT_TOTAL_MISMATCH, {
      linesTotal: fromMilli(total),
      bankAmount: fromMilli(amountMilli),
    });
  }
  return lines;
}

export interface RuleSplit {
  accountId: number;
  percent?: number | null;
  amount?: number | null;
  description?: string | null;
  classId?: number | null;
  locationId?: number | null;
}

/**
 * Allocates a rule split over the bank amount (milli). Percent: largest remainder, parts always equal
 * the amount; percentages must total 100. Amount: fixed lines plus exactly one remainder line (no
 * amount); returns null (no suggestion) when the fixed lines exceed the bank amount.
 */
export function allocateRuleSplit(
  mode: 'percent' | 'amount',
  splits: RuleSplit[],
  amountMilli: number,
): Array<RuleSplit & { amountMilli: number }> | null {
  if (!splits.length || splits.some((s) => !s.accountId)) return null;
  if (mode === 'percent') {
    // percent in 1/10000 units to avoid float sums (e.g. 33.33 + 33.33 + 33.34).
    const bp = splits.map((s) => Math.round(Number(s.percent || 0) * 10000));
    if (bp.some((p) => p <= 0) || bp.reduce((a, p) => a + p, 0) !== 1000000) {
      return null;
    }
    const raw = bp.map((p) => (amountMilli * p) / 1000000);
    const floor = raw.map((r) => Math.floor(r));
    let left = amountMilli - floor.reduce((a, f) => a + f, 0);
    const order = raw
      .map((r, i) => ({ i, frac: r - Math.floor(r) }))
      .sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (const { i } of order) {
      if (left <= 0) break;
      floor[i] += 1;
      left -= 1;
    }
    return splits.map((s, i) => ({ ...s, amountMilli: floor[i] }));
  }
  const remainder = splits.filter(
    (s) => s.amount === null || s.amount === undefined,
  );
  if (remainder.length !== 1) return null;
  const fixed = splits.reduce(
    (a, s) => a + (s === remainder[0] ? 0 : toMilli(s.amount)),
    0,
  );
  if (
    splits.some((s) => s !== remainder[0] && toMilli(s.amount) <= 0) ||
    fixed >= amountMilli
  ) {
    return null;
  }
  return splits.map((s) => ({
    ...s,
    amountMilli: s === remainder[0] ? amountMilli - fixed : toMilli(s.amount),
  }));
}

/** For review / Categorized / Excluded for an engine uncategorized line. */
export function classifyFeedLine(line: {
  excludedAt?: unknown;
  categorized?: boolean | number;
  matchedBankTransactions?: unknown[];
}): 'review' | 'categorized' | 'excluded' {
  if (line.excludedAt) return 'excluded';
  if (line.categorized || (line.matchedBankTransactions?.length ?? 0) > 0) {
    return 'categorized';
  }
  return 'review';
}
