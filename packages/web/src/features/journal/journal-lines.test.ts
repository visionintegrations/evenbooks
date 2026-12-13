import { describe, expect, it } from 'vitest';
import {
  blankRows,
  deleteRow,
  firstOfNextMonth,
  formatRowAmount,
  journalProblems,
  journalTotals,
  newJournalRow,
  reverseLines,
  rowsFromLines,
  setRowAccount,
  setRowAmount,
  setRowField,
  sharedClass,
  toJournalLines,
  type JournalRefs,
  type JournalRow,
} from './journal-lines';

const TYPES: Record<string, string> = {
  exp: 'expense',
  bank: 'bank',
  ar: 'accounts-receivable',
  ap: 'accounts-payable',
};
const refs: JournalRefs = {
  accountType: (id) => TYPES[id],
  isCustomer: (id) => id.startsWith('c'),
  isVendor: (id) => id.startsWith('v'),
};
const row = (p: Partial<JournalRow>): JournalRow => ({ ...newJournalRow(), ...p });
const messages = (rows: JournalRow[]) => journalProblems(rows, refs).map((p) => p.message);

describe('journal entry grid', () => {
  it('starts with two blank rows', () => {
    expect(blankRows()).toHaveLength(2);
  });

  it('typing a debit clears the credit and vice versa; typing in the last row adds a row', () => {
    let rows = [row({ credit: '5' }), row({})];
    rows = setRowAmount(rows, 0, 'debit', '10');
    expect(rows[0]).toMatchObject({ debit: '10', credit: '' });
    expect(rows).toHaveLength(2);
    rows = setRowAmount(rows, 1, 'credit', '10');
    expect(rows[1]).toMatchObject({ credit: '10', debit: '' });
    expect(rows).toHaveLength(3);
    // Clearing a cell does not wipe the other side.
    rows = setRowAmount(rows, 1, 'debit', '');
    expect(rows[1]!.credit).toBe('10');
  });

  it('totals in integer cents with QuickMath and rounding', () => {
    const rows = [row({ debit: '100+20.455' }), row({ credit: '0.1' }), row({ credit: '0.2' })];
    expect(journalTotals(rows)).toEqual({ debit: 12046, credit: 30, diff: 12016 });
    expect(formatRowAmount(rows, 0, 'debit')[0]!.debit).toBe('120.46');
  });

  it('choosing an account on an empty row fills the balancing amount on the right side', () => {
    let rows = [row({ accountId: 'exp', debit: '250' }), row({})];
    rows = setRowAccount(rows, 1, 'bank');
    expect(rows[1]).toMatchObject({ accountId: 'bank', credit: '250.00', debit: '' });
    expect(rows).toHaveLength(3);
    // Credits ahead → the fill goes to Debits.
    let other = [row({ accountId: 'bank', credit: '40.5' }), row({})];
    other = setRowAccount(other, 1, 'exp');
    expect(other[1]).toMatchObject({ debit: '40.50', credit: '' });
    // A row that already has an amount keeps it; a balanced entry fills nothing.
    expect(setRowAccount([row({ debit: '7' }), row({ credit: '3' })], 1, 'exp')[1]!.credit).toBe('3');
    expect(setRowAccount([row({ debit: '7' }), row({ credit: '7' }), row({})], 2, 'exp')[2]).toMatchObject({
      debit: '',
      credit: '',
    });
  });

  it('a blank description copies the nearest description above', () => {
    const rows = [row({ description: 'Accrue rent' }), row({}), row({})];
    expect(setRowAccount(rows, 2, 'bank')[2]!.description).toBe('Accrue rent');
    expect(setRowAccount([row({}), row({ description: 'Mine' })], 1, 'bank')[1]!.description).toBe('Mine');
  });

  it('setRowField adds a trailing row only when something was typed', () => {
    const rows = [row({}), row({})];
    expect(setRowField(rows, 1, { description: 'x' })).toHaveLength(3);
    expect(setRowField(rows, 1, { description: '' })).toHaveLength(2);
  });

  it('deleting keeps at least two rows', () => {
    expect(deleteRow([row({}), row({})], 0)).toHaveLength(2);
    expect(deleteRow([row({ debit: '1' }), row({}), row({})], 0)).toHaveLength(2);
  });

  it('validation: lines, accounts, amounts, balance, A/R and A/P names', () => {
    expect(messages(blankRows())).toEqual(['Add at least two lines: one debit and one credit']);
    expect(
      messages([row({ accountId: 'exp', debit: '250' }), row({ accountId: 'bank', credit: '200' })]),
    ).toEqual(['Debits and credits must be equal. Out of balance by $50.00']);
    expect(messages([row({ debit: '5' }), row({ accountId: 'bank' })])).toEqual([
      'Line 1: choose an account',
      'Line 2: enter a debit or a credit',
      'Debits and credits must be equal. Out of balance by $5.00',
    ]);
    expect(
      messages([row({ accountId: 'exp', debit: 'abc' }), row({ accountId: 'bank', credit: '-3' })]),
    ).toEqual([
      'Line 1: enter a valid amount',
      'Line 2: amounts can’t be negative',
      'Debits and credits must be equal. Out of balance by $3.00',
    ]);
    expect(
      messages([
        row({ accountId: 'ar', debit: '10', contactId: 'v1' }),
        row({ accountId: 'ap', credit: '10' }),
      ]),
    ).toEqual([
      'Line 1: choose a customer in the Name column for an Accounts Receivable (A/R) line',
      'Line 2: choose a vendor in the Name column for an Accounts Payable (A/P) line',
    ]);
    expect(
      messages([
        row({ accountId: 'ar', debit: '10', contactId: 'c1' }),
        row({ accountId: 'ap', credit: '10', contactId: 'v1' }),
      ]),
    ).toEqual([]);
  });

  it('maps used rows to lines; header class goes on every line when classes are per transaction', () => {
    const rows = [
      row({ accountId: 'exp', debit: '250', description: ' Rent ', classId: 'k1' }),
      row({ accountId: 'bank', credit: '250' }),
      row({}),
    ];
    expect(toJournalLines(rows, { classesPerLine: true, headerClassId: null })).toEqual([
      { accountId: 'exp', debit: 25000, credit: 0, description: 'Rent', contactId: null, classId: 'k1' },
      { accountId: 'bank', debit: 0, credit: 25000, description: '', contactId: null, classId: null },
    ]);
    expect(
      toJournalLines(rows, { classesPerLine: false, headerClassId: 'k9' }).map((l) => l.classId),
    ).toEqual(['k9', 'k9']);
  });

  it('round-trips saved lines, reverses them and finds a shared class', () => {
    const lines = [
      { accountId: 'exp', debit: 25000, credit: 0, description: 'Rent', contactId: null, classId: 'k1' },
      { accountId: 'bank', debit: 0, credit: 25000, description: '', contactId: 'v1', classId: 'k1' },
    ];
    const rows = rowsFromLines(lines);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ debit: '250.00', credit: '' });
    expect(rows[1]).toMatchObject({ debit: '', credit: '250.00', contactId: 'v1' });
    expect(reverseLines(lines).map((l) => [l.debit, l.credit])).toEqual([
      [0, 25000],
      [25000, 0],
    ]);
    expect(sharedClass(lines)).toBe('k1');
    expect(sharedClass([lines[0]!, { ...lines[1]!, classId: null }])).toBe('');
  });

  it('first day of next month, across the year end', () => {
    expect(firstOfNextMonth('2026-12-13')).toBe('2027-01-01');
    expect(firstOfNextMonth('2026-01-31')).toBe('2026-02-01');
  });
});
