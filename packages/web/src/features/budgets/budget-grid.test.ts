import { describe, expect, it } from 'vitest';
import type { BudgetGridAccount, BudgetPeriod } from '@/data/types';
import {
  applyPaste,
  clearRow,
  copyAcross,
  dirtyCells,
  editText,
  gridTotals,
  groupAccounts,
  isBlock,
  moveFocus,
  parseCell,
  parseClipboard,
  rowOrder,
  rowTotal,
  splitEvenly,
  splitPreview,
  valuesFromGrid,
} from './budget-grid';

const P: BudgetPeriod[] = [
  { key: '2026-01-01', label: 'Jan 2026', months: ['2026-01-01'] },
  { key: '2026-02-01', label: 'Feb 2026', months: ['2026-02-01'] },
  { key: '2026-03-01', label: 'Mar 2026', months: ['2026-03-01'] },
];

const acct = (id: string, section: BudgetGridAccount['section'], cells = {}): BudgetGridAccount => ({
  id,
  name: `Account ${id}`,
  code: null,
  accountType: 'x',
  section,
  parentAccountId: null,
  cells,
  total: 0,
});

const ACCOUNTS = [
  acct('exp', 'expenses', { '2026-01-01': 4000 }),
  acct('inc', 'income', { '2026-01-01': 10000, '2026-02-01': 12000 }),
  acct('cogs', 'cost_of_goods_sold', { '2026-01-01': 3000 }),
  acct('oi', 'other_income', { '2026-03-01': 500 }),
  acct('oe', 'other_expenses', { '2026-03-01': 200 }),
];

describe('budget grid model', () => {
  it('groups rows by P&L section in order and drops empty sections', () => {
    expect(groupAccounts(ACCOUNTS).map((g) => g.label)).toEqual([
      'Income',
      'Cost of goods sold',
      'Expenses',
      'Other income',
      'Other expenses',
    ]);
    expect(rowOrder(ACCOUNTS)).toEqual(['inc', 'cogs', 'exp', 'oi', 'oe']);
    expect(groupAccounts([acct('a', 'expenses')]).map((g) => g.key)).toEqual(['expenses']);
  });

  it('totals rows, sections per period and net income', () => {
    const v = valuesFromGrid({ accounts: ACCOUNTS });
    expect(rowTotal(v, 'inc', P)).toBe(22000);
    const t = gridTotals(v, ACCOUNTS, P);
    expect(t.sections.income).toEqual({
      '2026-01-01': 10000,
      '2026-02-01': 12000,
      '2026-03-01': 0,
      total: 22000,
    });
    expect(t.sections.expenses.total).toBe(4000);
    // 22000 - 3000 - 4000 + 500 - 200
    expect(t.grand.total).toBe(15300);
    expect(t.grand['2026-01-01']).toBe(3000);
    expect(t.grand['2026-03-01']).toBe(300);
  });

  it('copies the first amount across the row and clears a row', () => {
    const v = valuesFromGrid({ accounts: ACCOUNTS });
    const copied = copyAcross(v, 'inc', P);
    expect(copied.inc).toEqual({ '2026-01-01': 10000, '2026-02-01': 10000, '2026-03-01': 10000 });
    expect(copied.exp).toBe(v.exp);
    expect(rowTotal(clearRow(v, 'inc', P), 'inc', P)).toBe(0);
  });

  it('diffs only changed cells (Save sends these)', () => {
    const original = valuesFromGrid({ accounts: ACCOUNTS });
    let current = copyAcross(original, 'inc', P);
    current = clearRow(current, 'oe', P);
    expect(dirtyCells(original, current, rowOrder(ACCOUNTS), P)).toEqual([
      { accountId: 'inc', period: '2026-02-01', amount: 10000 },
      { accountId: 'inc', period: '2026-03-01', amount: 10000 },
      { accountId: 'oe', period: '2026-03-01', amount: 0 },
    ]);
    expect(dirtyCells(original, original, rowOrder(ACCOUNTS), P)).toEqual([]);
  });

  it('parses typed and pasted amounts', () => {
    expect(parseCell('1,234.56')).toBe(123456);
    expect(parseCell('$1,234.56')).toBe(123456);
    expect(parseCell('(12.00)')).toBe(-1200);
    expect(parseCell('-7')).toBe(-700);
    expect(parseCell('  ')).toBe(0);
    expect(parseCell('-')).toBe(0);
    expect(parseCell('abc')).toBeNull();
    expect(parseCell('1.005')).toBe(101);
  });

  it('splits a clipboard block into rows and cells', () => {
    expect(parseClipboard('1\t2\r\n3\t4\r\n')).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
    expect(parseClipboard('5')).toEqual([['5']]);
    expect(isBlock('12.50')).toBe(false);
    expect(isBlock('12.50\n')).toBe(false);
    expect(isBlock('1\t2')).toBe(true);
    expect(isBlock('1\n2')).toBe(true);
  });

  it('pastes a block from the focused cell, tolerating blanks and clipping at the edges', () => {
    const rows = rowOrder(ACCOUNTS);
    const v = valuesFromGrid({ accounts: ACCOUNTS });
    const r = applyPaste(v, rows, P, { row: 1, col: 1 }, '"$1,000.00"\t(5.00)\t9\n\tx\t2\n');
    // Row 1 = cogs, columns Feb..Mar; the third column falls outside.
    expect(r.values.cogs?.['2026-02-01']).toBeUndefined(); // quoted text is not an amount
    expect(r.values.cogs?.['2026-03-01']).toBe(-500);
    expect(r.values.exp?.['2026-02-01']).toBe(0); // blank clears
    expect(r.values.exp?.['2026-03-01']).toBe(v.exp?.['2026-03-01']); // "x" left unchanged
    expect(r).toMatchObject({ applied: 2, invalid: 2, clipped: 2 });
    const plain = applyPaste(v, rows, P, { row: 0, col: 0 }, '1,234.56\t2\t3');
    expect(plain.values.inc).toEqual({ '2026-01-01': 123456, '2026-02-01': 200, '2026-03-01': 300 });
  });

  it('moves focus with arrows, Enter and Tab', () => {
    const size = { rows: 3, cols: 3 };
    expect(moveFocus({ row: 0, col: 0 }, 'up', size)).toBeNull();
    expect(moveFocus({ row: 0, col: 0 }, 'down', size)).toEqual({ row: 1, col: 0 });
    expect(moveFocus({ row: 1, col: 2 }, 'right', size)).toBeNull();
    expect(moveFocus({ row: 1, col: 2 }, 'next', size)).toEqual({ row: 2, col: 0 });
    expect(moveFocus({ row: 1, col: 0 }, 'prev', size)).toEqual({ row: 0, col: 2 });
    expect(moveFocus({ row: 2, col: 2 }, 'next', size)).toBeNull();
    expect(moveFocus({ row: 1, col: 1 }, 'left', size)).toEqual({ row: 1, col: 0 });
  });

  it('splits a quarter or year evenly to the cent, remainder in the last month (as the server does)', () => {
    expect(splitEvenly(10000, 3)).toEqual([3333, 3333, 3334]);
    expect(splitEvenly(100000, 12).reduce((s, x) => s + x, 0)).toBe(100000);
    expect(splitEvenly(100000, 12).slice(-2)).toEqual([8333, 8337]);
    expect(splitEvenly(-10000, 3)).toEqual([-3333, -3333, -3334]);
    expect(splitEvenly(2, 3)).toEqual([0, 0, 2]);
    expect(splitEvenly(500, 1)).toEqual([500]);
    expect(splitEvenly(500, 0)).toEqual([]);
    const q: BudgetPeriod = {
      key: '2026-01-01',
      label: 'Q1 2026',
      months: ['2026-01-01', '2026-02-01', '2026-03-01'],
    };
    expect(splitPreview(10000, q)).toEqual([
      { month: '2026-01-01', amount: 3333 },
      { month: '2026-02-01', amount: 3333 },
      { month: '2026-03-01', amount: 3334 },
    ]);
  });

  it('formats cents as editable text', () => {
    expect(editText(0)).toBe('');
    expect(editText(123450)).toBe('1234.50');
    expect(editText(-5)).toBe('-0.05');
  });
});
