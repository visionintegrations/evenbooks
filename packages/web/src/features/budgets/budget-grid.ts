/**
 * Budget grid model (M7.4c): pure functions over integer cents, so the grid page holds no rules.
 *
 * - `values` is the editable state: account id → period key → cents (0 / missing = blank).
 * - Paste accepts a block copied from a spreadsheet (tab-separated columns, newline-separated rows).
 * - Totals are per account row, per section and period, and the grand total (net income).
 * - `dirtyCells` is what Save sends: only cells whose amount changed.
 * - `splitEvenly` previews how the server stores a quarter/year amount: evenly per month, remainder in the LAST
 *   month (100.00 over 3 months = 33.33, 33.33, 33.34).
 */
import { parseMoney, type Cents } from '@/lib/money';
import type {
  BudgetCellChange,
  BudgetGrid,
  BudgetGridAccount,
  BudgetInterval,
  BudgetPeriod,
  BudgetSection,
  BudgetSubdivideBy,
} from '@/data/types';

export type GridValues = Record<string, Record<string, Cents>>;

export const SECTIONS: { key: BudgetSection; label: string }[] = [
  { key: 'income', label: 'Income' },
  { key: 'cost_of_goods_sold', label: 'Cost of goods sold' },
  { key: 'expenses', label: 'Expenses' },
  { key: 'other_income', label: 'Other income' },
  { key: 'other_expenses', label: 'Other expenses' },
];

/** +1 when a section adds to net income, -1 when it subtracts. */
const SIGN: Record<BudgetSection, 1 | -1> = {
  income: 1,
  cost_of_goods_sold: -1,
  expenses: -1,
  other_income: 1,
  other_expenses: -1,
};

export const INTERVAL_LABELS: Record<BudgetInterval, string> = {
  month: 'Monthly',
  quarter: 'Quarterly',
  year: 'Yearly',
};

export const SUBDIVIDE_LABELS: Record<BudgetSubdivideBy, string> = {
  none: 'None',
  location: 'Location',
  class: 'Class',
  customer: 'Customer',
};

/** Field order of the Add budget form: None, Location, Class, Customer. */
export const SUBDIVIDE_OPTIONS: BudgetSubdivideBy[] = ['none', 'location', 'class', 'customer'];
export const INTERVAL_OPTIONS: BudgetInterval[] = ['month', 'quarter', 'year'];

export function valuesFromGrid(grid: Pick<BudgetGrid, 'accounts'>): GridValues {
  const out: GridValues = {};
  for (const a of grid.accounts) out[a.id] = { ...a.cells };
  return out;
}

/** Accounts grouped by section, in section order; empty sections dropped. Parents come before their children. */
export function groupAccounts(
  accounts: BudgetGridAccount[],
): { key: BudgetSection; label: string; accounts: BudgetGridAccount[] }[] {
  return SECTIONS.map((s) => ({ ...s, accounts: accounts.filter((a) => a.section === s.key) })).filter(
    (g) => g.accounts.length > 0,
  );
}

/** Account ids in grid (row) order: the order keyboard navigation and paste follow. */
export function rowOrder(accounts: BudgetGridAccount[]): string[] {
  return groupAccounts(accounts).flatMap((g) => g.accounts.map((a) => a.id));
}

export const cellOf = (values: GridValues, accountId: string, period: string): Cents =>
  values[accountId]?.[period] ?? 0;

export function setCell(values: GridValues, accountId: string, period: string, cents: Cents): GridValues {
  return { ...values, [accountId]: { ...values[accountId], [period]: cents } };
}

export function rowTotal(values: GridValues, accountId: string, periods: BudgetPeriod[]): Cents {
  return periods.reduce((s, p) => s + cellOf(values, accountId, p.key), 0);
}

/** "Copy across": the first period's amount to every period of the row. */
export function copyAcross(values: GridValues, accountId: string, periods: BudgetPeriod[]): GridValues {
  const first = periods[0];
  if (!first) return values;
  const v = cellOf(values, accountId, first.key);
  return { ...values, [accountId]: Object.fromEntries(periods.map((p) => [p.key, v])) };
}

export function clearRow(values: GridValues, accountId: string, periods: BudgetPeriod[]): GridValues {
  return { ...values, [accountId]: Object.fromEntries(periods.map((p) => [p.key, 0])) };
}

export interface GridTotals {
  /** section → period key → cents, plus `total`. */
  sections: Record<BudgetSection, Record<string, Cents>>;
  /** Net income per period key, plus `total`. */
  grand: Record<string, Cents>;
}

export function gridTotals(
  values: GridValues,
  accounts: BudgetGridAccount[],
  periods: BudgetPeriod[],
): GridTotals {
  const keys = [...periods.map((p) => p.key), 'total'];
  const zero = () => Object.fromEntries(keys.map((k) => [k, 0])) as Record<string, Cents>;
  const sections = Object.fromEntries(SECTIONS.map((s) => [s.key, zero()])) as GridTotals['sections'];
  const grand = zero();
  for (const a of accounts) {
    const sec = sections[a.section];
    if (!sec) continue;
    for (const p of periods) {
      const v = cellOf(values, a.id, p.key);
      sec[p.key] = (sec[p.key] ?? 0) + v;
      sec.total = (sec.total ?? 0) + v;
      grand[p.key] = (grand[p.key] ?? 0) + SIGN[a.section] * v;
      grand.total = (grand.total ?? 0) + SIGN[a.section] * v;
    }
  }
  return { sections, grand };
}

/** Cells whose amount differs from the loaded grid (Save sends only these). */
export function dirtyCells(
  original: GridValues,
  current: GridValues,
  accountIds: string[],
  periods: BudgetPeriod[],
): BudgetCellChange[] {
  const out: BudgetCellChange[] = [];
  for (const accountId of accountIds) {
    for (const p of periods) {
      const before = cellOf(original, accountId, p.key);
      const after = cellOf(current, accountId, p.key);
      if (before !== after) out.push({ accountId, period: p.key, amount: after });
    }
  }
  return out;
}

/**
 * One typed or pasted cell. Blank (or a lone "-") clears the cell (0); otherwise "1,234.56", "$1,234.56",
 * "(12.00)" and "-12" are understood. Returns null for text that is not an amount.
 */
export function parseCell(text: string): Cents | null {
  const t = text.trim();
  if (t === '' || t === '-') return 0;
  return parseMoney(t);
}

/** A clipboard block as rows of cells: tab-separated columns, CRLF/LF rows, one trailing newline ignored. */
export function parseClipboard(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((l) => l.split('\t'));
}

/** True when the clipboard holds more than one cell (the grid takes over the paste). */
export const isBlock = (text: string): boolean => /[\t\n\r]/.test(text.replace(/\r?\n$/, ''));

export interface PasteResult {
  values: GridValues;
  /** Cells set. */
  applied: number;
  /** Cells that were not amounts (left unchanged). */
  invalid: number;
  /** Cells that fell outside the grid (ignored). */
  clipped: number;
}

/** Pastes a block starting at (row, col) of the grid; `rows` are account ids in grid order. */
export function applyPaste(
  values: GridValues,
  rows: string[],
  periods: BudgetPeriod[],
  start: { row: number; col: number },
  text: string,
): PasteResult {
  let next = values;
  let applied = 0;
  let invalid = 0;
  let clipped = 0;
  parseClipboard(text).forEach((line, r) => {
    line.forEach((raw, c) => {
      const accountId = rows[start.row + r];
      const period = periods[start.col + c];
      if (!accountId || !period) {
        clipped += 1;
        return;
      }
      const cents = parseCell(raw);
      if (cents === null) {
        invalid += 1;
        return;
      }
      next = setCell(next, accountId, period.key, cents);
      applied += 1;
    });
  });
  return { values: next, applied, invalid, clipped };
}

/** The cell to focus after a navigation key, or null to leave focus where it is. */
export function moveFocus(
  pos: { row: number; col: number },
  key: 'up' | 'down' | 'left' | 'right' | 'next' | 'prev',
  size: { rows: number; cols: number },
): { row: number; col: number } | null {
  const { row, col } = pos;
  switch (key) {
    case 'up':
      return row > 0 ? { row: row - 1, col } : null;
    case 'down':
      return row < size.rows - 1 ? { row: row + 1, col } : null;
    case 'left':
      return col > 0 ? { row, col: col - 1 } : null;
    case 'right':
      return col < size.cols - 1 ? { row, col: col + 1 } : null;
    case 'next':
      if (col < size.cols - 1) return { row, col: col + 1 };
      return row < size.rows - 1 ? { row: row + 1, col: 0 } : null;
    case 'prev':
      if (col > 0) return { row, col: col - 1 };
      return row > 0 ? { row: row - 1, col: size.cols - 1 } : null;
  }
}

/**
 * Splits an amount evenly to the cent over `n` months, the remainder in the last month (as the server stores a
 * quarterly or yearly amount). Works for negative amounts too (the remainder carries the sign).
 */
export function splitEvenly(cents: Cents, n: number): Cents[] {
  if (n <= 0) return [];
  const base = Math.trunc(cents / n);
  const out: Cents[] = Array.from({ length: n }, () => base);
  out[n - 1] = cents - base * (n - 1);
  return out;
}

/** The monthly amounts a period's cell will be saved as. */
export function splitPreview(cents: Cents, period: BudgetPeriod): { month: string; amount: Cents }[] {
  const parts = splitEvenly(cents, period.months.length);
  return period.months.map((month, i) => ({ month, amount: parts[i] ?? 0 }));
}

/** Cents → plain editable text ("1234.5" → "1234.50"); blank for 0. */
export function editText(cents: Cents): string {
  if (!cents) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
