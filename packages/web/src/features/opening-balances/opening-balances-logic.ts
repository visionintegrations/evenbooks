/**
 * Opening-balance wizard rules, pure and in integer cents. The grid reuses the journal-entry rows and helpers
 * (`features/journal/journal-lines.ts`); this module adds what is specific to opening balances: balance-sheet
 * accounts only, one row per account, and the Opening Balance Equity difference. The engine re-checks all of it;
 * the review step shows the engine's figures, not these.
 */
import type { Account } from '@/data/types';
import { cell } from '@/features/expenses/purchase-lines';
import {
  newJournalRow,
  rowCredit,
  rowDebit,
  rowUsed,
  type JournalRow,
} from '@/features/journal/journal-lines';
import { ACCOUNT_GROUPS } from '@/lib/accounts';
import { formatMoney, type Cents } from '@/lib/money';
import type { OpeningLineInput, OpeningPlanError, OpeningPreview } from './types';

/** Engine types of the balance-sheet groups (Bank through Equity in the QBO type order). */
export const BALANCE_SHEET_TYPES: string[] = ACCOUNT_GROUPS.slice(
  0,
  ACCOUNT_GROUPS.findIndex((g) => g.label === 'Equity') + 1,
).flatMap((g) => g.types);

export const isBalanceSheetType = (accountType: string | undefined) =>
  accountType !== undefined && BALANCE_SHEET_TYPES.includes(accountType);

export const isReceivableOrPayable = (accountType: string | undefined) =>
  accountType === 'accounts-receivable' || accountType === 'accounts-payable';

export const balanceSheetAccounts = (accounts: Account[]) =>
  accounts.filter((a) => isBalanceSheetType(a.accountType));

const OBE_NAME = 'opening balance equity';

/** The engine's seeded Opening Balance Equity account (the web account list carries no slug, so by name). */
export const findObeAccount = (accounts: Account[]) =>
  accounts.find((a) => a.accountType === 'equity' && a.name.trim().toLowerCase() === OBE_NAME);

const pad = (n: number) => String(n).padStart(2, '0');

/** Last day of the month before `now`'s month (local time). */
export function defaultConversionDate(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), 0);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const onOrBeforeClosing = (date: string, closingDate: string | null) =>
  Boolean(closingDate && date && date <= closingDate);

export interface OpeningTotals {
  debit: Cents;
  credit: Cents;
  /** Opening Balance Equity is one of the rows: the grid is a full trial balance and must balance itself. */
  tbMode: boolean;
  /**
   * Without an OBE row: the Opening Balance Equity line, positive = credit, negative = debit. 0 in TB mode.
   * A/R and A/P rows are left out: the engine only checks them against the imported open items, never posts them.
   */
  obe: Cents;
  /** In TB mode: debits minus credits (0 when balanced). 0 otherwise. */
  outOfBalance: Cents;
}

export function openingTotals(
  rows: JournalRow[],
  obeId: string | undefined,
  accountType: (accountId: string) => string | undefined = () => undefined,
): OpeningTotals {
  const used = rows.filter(rowUsed);
  const debit = used.reduce((s, r) => s + rowDebit(r), 0);
  const credit = used.reduce((s, r) => s + rowCredit(r), 0);
  const tbMode = Boolean(obeId) && used.some((r) => r.accountId === obeId);
  const posted = used.filter((r) => !isReceivableOrPayable(accountType(r.accountId)));
  const postedNet = posted.reduce((s, r) => s + rowDebit(r) - rowCredit(r), 0);
  return {
    debit,
    credit,
    tbMode,
    obe: tbMode ? 0 : postedNet,
    outOfBalance: tbMode ? debit - credit : 0,
  };
}

/** Choosing an account sets just the account (the journal grid's auto-balance would invent the OBE amount). */
export function setOpeningAccount(rows: JournalRow[], i: number, accountId: string): JournalRow[] {
  const next = rows.map((r, j) => (j === i ? { ...r, accountId } : r));
  return accountId && i === rows.length - 1 ? [...next, newJournalRow()] : next;
}

export interface OpeningRefs {
  accountType: (accountId: string) => string | undefined;
  accountName?: (accountId: string) => string | undefined;
  obeId: string | undefined;
}

export interface OpeningProblem {
  /** 0-based grid row; null for the whole entry. */
  row: number | null;
  message: string;
}

const badNumber = (text: string) => text.trim() !== '' && cell(text) === null;

/** Every reason the grid can't go to review yet, in row order; whole-entry problems last. */
export function openingProblems(rows: JournalRow[], refs: OpeningRefs): OpeningProblem[] {
  const problems: OpeningProblem[] = [];
  const firstLine = new Map<string, number>();
  let used = 0;
  rows.forEach((r, i) => {
    if (!rowUsed(r)) return;
    used += 1;
    const n = i + 1;
    if (badNumber(r.debit) || badNumber(r.credit))
      return problems.push({ row: i, message: `Line ${n}: enter a valid amount` });
    if (rowDebit(r) < 0 || rowCredit(r) < 0)
      return problems.push({ row: i, message: `Line ${n}: amounts can’t be negative` });
    if (!r.accountId) return problems.push({ row: i, message: `Line ${n}: choose an account` });
    if (!isBalanceSheetType(refs.accountType(r.accountId)))
      return problems.push({
        row: i,
        message: `Line ${n}: opening balances go on balance-sheet accounts only`,
      });
    const earlier = firstLine.get(r.accountId);
    if (earlier !== undefined) {
      const name = refs.accountName?.(r.accountId) ?? 'This account';
      return problems.push({ row: i, message: `Line ${n}: ${name} is already on line ${earlier}` });
    }
    firstLine.set(r.accountId, n);
    if (rowDebit(r) === 0 && rowCredit(r) === 0)
      problems.push({ row: i, message: `Line ${n}: enter a debit or a credit` });
  });
  if (used === 0) return [{ row: null, message: 'Enter at least one opening balance' }];
  const t = openingTotals(rows, refs.obeId);
  if (t.tbMode && t.outOfBalance !== 0)
    problems.push({
      row: null,
      message: `Out of balance by ${formatMoney(Math.abs(t.outOfBalance), { symbol: true })}`,
    });
  return problems;
}

/** Used rows → engine lines, in grid order. */
export const toOpeningLines = (rows: JournalRow[]): OpeningLineInput[] =>
  rows.filter(rowUsed).map((r) => ({ accountId: r.accountId, debit: rowDebit(r), credit: rowCredit(r) }));

/** For each engine line index, the grid row it came from (maps the engine's `line` back to a row). */
export const lineRowIndexes = (rows: JournalRow[]): number[] =>
  rows.flatMap((r, i) => (rowUsed(r) ? [i] : []));

const centsText = (c: Cents) => (c ? (c / 100).toFixed(2) : '');

/**
 * A posted opening journal → grid rows (plus one blank row). Every line comes back, Opening Balance Equity
 * included, so a re-entry opens as a balanced trial balance (the posted journal can't tell a typed OBE row
 * from the engine's difference line).
 */
export function rowsFromOpeningJournal(lines: OpeningLineInput[]): JournalRow[] {
  const rows = lines.map((l) => ({
    ...newJournalRow(),
    accountId: l.accountId,
    debit: centsText(l.debit),
    credit: centsText(l.credit),
  }));
  return [...rows, ...Array.from({ length: Math.max(1, 2 - rows.length) }, newJournalRow)];
}

/** What needs the "post anyway" confirmation: earlier-dated transactions or an A/R / A/P difference. */
export function forceReasons(p: OpeningPreview) {
  const conflicts = p.conflicts.count > 0;
  const arAp = p.errors.some((e) => e.code === 'AR_AP_MISMATCH');
  return { conflicts, arAp, any: conflicts || arAp };
}

/** Errors that no confirmation can override (A/R / A/P differences post with `force`). */
export const blockingErrors = (p: OpeningPreview): OpeningPlanError[] =>
  p.errors.filter((e) => e.code !== 'AR_AP_MISMATCH');

/** Differences the user can post over after ticking the confirmation (A/R / A/P vs the imported open items). */
export const confirmableErrors = (p: OpeningPreview): OpeningPlanError[] =>
  p.errors.filter((e) => e.code === 'AR_AP_MISMATCH');

/** Engine reference types in words, for the conflicts card. */
export function conflictTypeLabel(type: string): string {
  const spaced = type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}
