/**
 * Journal entry grid (spec 3.17), pure and in integer cents. Cells stay strings while editing (QuickMath, partial
 * input); the mappers turn them into `JournalLineInput`s for the data source.
 */
import { cell, formatMoneyCell, moneyCents } from '@/features/expenses/purchase-lines';
import type { JournalLineInput } from '@/data/types';
import { formatMoney } from '@/lib/money';

export interface JournalRow {
  key: string;
  accountId: string;
  debit: string;
  credit: string;
  description: string;
  contactId: string;
  classId: string;
}

let seq = 0;
export const newJournalRow = (): JournalRow => ({
  key: `j${++seq}`,
  accountId: '',
  debit: '',
  credit: '',
  description: '',
  contactId: '',
  classId: '',
});

export const blankRows = (): JournalRow[] => [newJournalRow(), newJournalRow()];

export const rowDebit = (r: JournalRow) => moneyCents(r.debit);
export const rowCredit = (r: JournalRow) => moneyCents(r.credit);

const hasAmount = (r: JournalRow) => r.debit.trim() !== '' || r.credit.trim() !== '';
export const rowUsed = (r: JournalRow) =>
  Boolean(r.accountId || hasAmount(r) || r.description.trim() || r.contactId);

export interface JournalTotals {
  debit: number;
  credit: number;
  /** Debits minus credits; 0 when balanced. */
  diff: number;
}

export function journalTotals(rows: JournalRow[]): JournalTotals {
  const debit = rows.reduce((s, r) => s + rowDebit(r), 0);
  const credit = rows.reduce((s, r) => s + rowCredit(r), 0);
  return { debit, credit, diff: debit - credit };
}

/** Typing something into the last row adds a blank row (spec 3.0). */
function withTrailing(rows: JournalRow[], index: number, typed: boolean): JournalRow[] {
  return typed && index === rows.length - 1 ? [...rows, newJournalRow()] : rows;
}

/** Edits a text field of a row (description, name, class). */
export function setRowField(
  rows: JournalRow[],
  i: number,
  patch: Partial<Pick<JournalRow, 'description' | 'contactId' | 'classId'>>,
): JournalRow[] {
  const next = rows.map((r, j) => (j === i ? { ...r, ...patch } : r));
  const typed = Object.values(patch).some((v) => typeof v === 'string' && v.trim() !== '');
  return withTrailing(next, i, typed);
}

/** A row carries a debit or a credit, not both: typing one clears the other. */
export function setRowAmount(
  rows: JournalRow[],
  i: number,
  side: 'debit' | 'credit',
  text: string,
): JournalRow[] {
  const other = side === 'debit' ? 'credit' : 'debit';
  const next = rows.map((r, j) =>
    j === i ? { ...r, [side]: text, ...(text.trim() ? { [other]: '' } : {}) } : r,
  );
  return withTrailing(next, i, text.trim() !== '');
}

/** Tab/blur on an amount cell: QuickMath evaluated, rounded to the cent. */
export function formatRowAmount(rows: JournalRow[], i: number, side: 'debit' | 'credit'): JournalRow[] {
  return rows.map((r, j) => (j === i ? { ...r, [side]: formatMoneyCell(r[side]) } : r));
}

/**
 * Choosing an account (QBO behaviour): a row with no amount gets the amount that balances the other rows, on the
 * side that balances them; a blank description copies the nearest description above.
 */
export function setRowAccount(rows: JournalRow[], i: number, accountId: string): JournalRow[] {
  const row = rows[i]!;
  let patch: Partial<JournalRow> = { accountId };
  if (accountId && !hasAmount(row)) {
    const { diff } = journalTotals(rows.filter((_, j) => j !== i));
    if (diff > 0) patch = { ...patch, credit: (diff / 100).toFixed(2) };
    else if (diff < 0) patch = { ...patch, debit: (-diff / 100).toFixed(2) };
  }
  if (accountId && !row.description.trim()) {
    const above = rows
      .slice(0, i)
      .reverse()
      .find((r) => r.description.trim());
    if (above) patch = { ...patch, description: above.description };
  }
  const next = rows.map((r, j) => (j === i ? { ...r, ...patch } : r));
  return withTrailing(next, i, Boolean(accountId));
}

export function deleteRow(rows: JournalRow[], i: number): JournalRow[] {
  const next = rows.filter((_, j) => j !== i);
  return next.length >= 2 ? next : [...next, ...Array.from({ length: 2 - next.length }, newJournalRow)];
}

/** What the validator needs to know about accounts and names. */
export interface JournalRefs {
  accountType: (accountId: string) => string | undefined;
  isCustomer: (contactId: string) => boolean;
  isVendor: (contactId: string) => boolean;
}

export interface JournalProblem {
  line: number | null;
  message: string;
}

const badNumber = (text: string) => text.trim() !== '' && cell(text) === null;

/** Every reason the entry can't be saved yet, in grid order; the balance check comes last. */
export function journalProblems(rows: JournalRow[], refs: JournalRefs): JournalProblem[] {
  const problems: JournalProblem[] = [];
  const used = rows.map((r, i) => ({ r, n: i + 1 })).filter(({ r }) => rowUsed(r));
  if (used.length < 2) {
    problems.push({ line: null, message: 'Add at least two lines: one debit and one credit' });
  }
  for (const { r, n } of used) {
    if (badNumber(r.debit) || badNumber(r.credit)) {
      problems.push({ line: n, message: `Line ${n}: enter a valid amount` });
      continue;
    }
    if (rowDebit(r) < 0 || rowCredit(r) < 0) {
      problems.push({ line: n, message: `Line ${n}: amounts can’t be negative` });
      continue;
    }
    if (!r.accountId) problems.push({ line: n, message: `Line ${n}: choose an account` });
    else if (rowDebit(r) === 0 && rowCredit(r) === 0)
      problems.push({ line: n, message: `Line ${n}: enter a debit or a credit` });
    const type = r.accountId ? refs.accountType(r.accountId) : undefined;
    if (type === 'accounts-receivable' && !(r.contactId && refs.isCustomer(r.contactId)))
      problems.push({
        line: n,
        message: `Line ${n}: choose a customer in the Name column for an Accounts Receivable (A/R) line`,
      });
    if (type === 'accounts-payable' && !(r.contactId && refs.isVendor(r.contactId)))
      problems.push({
        line: n,
        message: `Line ${n}: choose a vendor in the Name column for an Accounts Payable (A/P) line`,
      });
  }
  const t = journalTotals(used.map(({ r }) => r));
  if (used.length >= 2 && t.diff !== 0)
    problems.push({
      line: null,
      message: `Debits and credits must be equal. Out of balance by ${formatMoney(Math.abs(t.diff), { symbol: true })}`,
    });
  else if (used.length >= 2 && t.debit === 0)
    problems.push({ line: null, message: 'Enter the amounts for this journal entry' });
  return problems;
}

/** Used rows → data-source lines. With classes per transaction the header class goes on every line. */
export function toJournalLines(
  rows: JournalRow[],
  opts: { classesPerLine: boolean; headerClassId: string | null },
): JournalLineInput[] {
  return rows.filter(rowUsed).map((r) => ({
    accountId: r.accountId,
    debit: rowDebit(r),
    credit: rowCredit(r),
    description: r.description.trim(),
    contactId: r.contactId || null,
    classId: opts.classesPerLine ? r.classId || null : opts.headerClassId,
  }));
}

const centsText = (c: number) => (c ? (c / 100).toFixed(2) : '');

/** Saved lines → grid rows, plus one blank row (at least two rows). */
export function rowsFromLines(lines: JournalLineInput[]): JournalRow[] {
  const rows = lines.map((l) => ({
    ...newJournalRow(),
    accountId: l.accountId,
    debit: centsText(l.debit),
    credit: centsText(l.credit),
    description: l.description,
    contactId: l.contactId ?? '',
    classId: l.classId ?? '',
  }));
  return [...rows, ...Array.from({ length: Math.max(1, 2 - rows.length) }, newJournalRow)];
}

/** The class shared by every line ('' when they differ or none is set), for a per-transaction header class. */
export function sharedClass(lines: JournalLineInput[]): string {
  const ids = new Set(lines.map((l) => l.classId ?? ''));
  return ids.size === 1 ? [...ids][0]! : '';
}

/** Reverse (spec 3.17): the same lines with debits and credits swapped. */
export function reverseLines(lines: JournalLineInput[]): JournalLineInput[] {
  return lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
}

/** The first day of the month after `iso` (a reversing entry's date). */
export function firstOfNextMonth(iso: string): string {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  const year = m === 12 ? y + 1 : y;
  const month = m === 12 ? 1 : m + 1;
  return `${year}-${String(month).padStart(2, '0')}-01`;
}
