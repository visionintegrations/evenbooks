import { describe, expect, it } from 'vitest';
import type { Account } from '@/data/types';
import { newJournalRow, setRowAmount, type JournalRow } from '@/features/journal/journal-lines';
import {
  balanceSheetAccounts,
  defaultConversionDate,
  findObeAccount,
  forceReasons,
  blockingErrors,
  confirmableErrors,
  lineRowIndexes,
  openingProblems,
  openingTotals,
  rowsFromOpeningJournal,
  setOpeningAccount,
  toOpeningLines,
  onOrBeforeClosing,
} from './opening-balances-logic';
import type { OpeningPreview } from './types';

const acct = (id: string, name: string, accountType: string): Account => ({
  id,
  name,
  code: '',
  accountType,
  detailType: null,
  parentId: null,
  description: '',
  active: true,
  balance: null,
  balanceSheet: true,
  system: false,
});

const ACCOUNTS: Account[] = [
  acct('1', 'Checking', 'bank'),
  acct('2', 'Savings', 'bank'),
  acct('3', 'Opening Balance Equity', 'equity'),
  acct('4', 'Visa', 'credit-card'),
  acct('5', 'Loan', 'long-term-liability'),
  acct('6', 'Accounts Receivable (A/R)', 'accounts-receivable'),
  acct('7', 'Rent', 'expense'),
  acct('8', 'Sales', 'income'),
];

const row = (accountId: string, debit = '', credit = ''): JournalRow => ({
  ...newJournalRow(),
  accountId,
  debit,
  credit,
});

const refs = {
  accountType: (id: string) => ACCOUNTS.find((a) => a.id === id)?.accountType,
  accountName: (id: string) => ACCOUNTS.find((a) => a.id === id)?.name,
  obeId: '3',
};

describe('opening balances logic', () => {
  it('defaults the conversion date to the last day of the previous month', () => {
    expect(defaultConversionDate(new Date(2026, 0, 15))).toBe('2025-12-31');
    expect(defaultConversionDate(new Date(2024, 2, 1))).toBe('2024-02-29');
  });

  it('lists only balance-sheet accounts and finds Opening Balance Equity', () => {
    expect(balanceSheetAccounts(ACCOUNTS).map((a) => a.id)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(findObeAccount(ACCOUNTS)?.id).toBe('3');
    expect(findObeAccount(ACCOUNTS.filter((a) => a.id !== '3'))).toBeUndefined();
  });

  it('sums cents and credits Opening Balance Equity with the difference (m1 worked example)', () => {
    const rows = [
      row('1', '10,000.00'),
      row('2', '2500'),
      row('4', '', '800.00'),
      row('5', '', '5,000'),
      newJournalRow(),
    ];
    const t = openingTotals(rows, '3');
    expect(t).toEqual({ debit: 1_250_000, credit: 580_000, tbMode: false, obe: 670_000, outOfBalance: 0 });
  });

  it('debits Opening Balance Equity when credits are larger, with no float drift', () => {
    const rows = [row('1', '0.1'), row('2', '0.2'), row('4', '', '0.31')];
    expect(openingTotals(rows, '3')).toMatchObject({ obe: -1, tbMode: false });
  });

  it('leaves A/R and A/P out of the Opening Balance Equity difference, like the engine', () => {
    const rows = [row('1', '100'), row('6', '30'), row('4', '', '20')];
    expect(openingTotals(rows, '3', refs.accountType)).toEqual({
      debit: 13_000,
      credit: 2_000,
      tbMode: false,
      obe: 8_000,
      outOfBalance: 0,
    });
  });

  it('switches to trial-balance mode when Opening Balance Equity is in the grid', () => {
    const rows = [row('1', '100'), row('3', '', '60')];
    expect(openingTotals(rows, '3')).toEqual({
      debit: 10_000,
      credit: 6_000,
      tbMode: true,
      obe: 0,
      outOfBalance: 4_000,
    });
    expect(openingProblems(rows, refs)).toContainEqual({ row: null, message: 'Out of balance by $40.00' });
    expect(openingProblems([row('1', '100'), row('3', '', '100')], refs)).toEqual([]);
  });

  it('typing a debit clears the credit on the same row (journal grid behaviour)', () => {
    const rows = setRowAmount([row('1', '', '5.00')], 0, 'debit', '7');
    expect(rows[0]).toMatchObject({ debit: '7', credit: '' });
  });

  it('flags duplicate accounts, missing accounts and missing amounts by row', () => {
    const rows = [row('1', '10'), row('1', '5'), row('', '3'), row('2'), newJournalRow()];
    expect(openingProblems(rows, refs)).toEqual([
      { row: 1, message: 'Line 2: Checking is already on line 1' },
      { row: 2, message: 'Line 3: choose an account' },
      { row: 3, message: 'Line 4: enter a debit or a credit' },
    ]);
  });

  it('flags bad and negative amounts and income accounts', () => {
    const rows = [row('1', 'abc'), row('2', '-5'), row('7', '5')];
    expect(openingProblems(rows, refs).map((p) => p.row)).toEqual([0, 1, 2]);
    expect(openingProblems(rows, refs)[2]!.message).toMatch(/balance-sheet account/);
  });

  it('needs at least one line', () => {
    expect(openingProblems([newJournalRow(), newJournalRow()], refs)).toEqual([
      { row: null, message: 'Enter at least one opening balance' },
    ]);
  });

  it('choosing an account sets only the account (no auto-balancing) and adds a trailing row', () => {
    const rows = [row('1', '100'), newJournalRow()];
    const next = setOpeningAccount(rows, 1, '2');
    expect(next[1]).toMatchObject({ accountId: '2', debit: '', credit: '' });
    expect(next).toHaveLength(3);
  });

  it('maps used rows to engine lines and engine line indexes back to rows', () => {
    const rows = [newJournalRow(), row('1', '10'), newJournalRow(), row('4', '', '2.5')];
    expect(toOpeningLines(rows)).toEqual([
      { accountId: '1', debit: 1_000, credit: 0 },
      { accountId: '4', debit: 0, credit: 250 },
    ]);
    expect(lineRowIndexes(rows)).toEqual([1, 3]);
  });

  it('prefills from a posted journal, keeping Opening Balance Equity as a row (trial-balance mode)', () => {
    const rows = rowsFromOpeningJournal([
      { accountId: '1', debit: 1_000_000, credit: 0 },
      { accountId: '3', debit: 0, credit: 1_000_000 },
    ]);
    expect(rows.slice(0, 2).map((r) => [r.accountId, r.debit, r.credit])).toEqual([
      ['1', '10000.00', ''],
      ['3', '', '10000.00'],
    ]);
    expect(rows).toHaveLength(3);
    expect(openingTotals(rows, '3')).toMatchObject({ tbMode: true, outOfBalance: 0 });
  });

  const preview = (patch: Partial<OpeningPreview>): OpeningPreview => ({
    conversionDate: '2025-12-31',
    journalId: null,
    tbMode: false,
    lines: [],
    totalDebit: 0,
    totalCredit: 0,
    openingBalanceEquity: 0,
    expectedObeBalance: 0,
    skipped: [],
    conflicts: { count: 0, earliestDate: null, types: [] },
    errors: [],
    warnings: [],
    ...patch,
  });

  it('splits force-able problems from blocking errors', () => {
    const mismatch = { code: 'AR_AP_MISMATCH', message: 'A/R differs', line: 0 };
    const dup = { code: 'DUPLICATE_ACCOUNT', message: 'dup', line: 1 };
    expect(forceReasons(preview({}))).toEqual({ conflicts: false, arAp: false, any: false });
    expect(
      forceReasons(preview({ errors: [mismatch], conflicts: { count: 2, earliestDate: null, types: [] } })),
    ).toEqual({ conflicts: true, arAp: true, any: true });
    expect(blockingErrors(preview({ errors: [mismatch, dup] }))).toEqual([dup]);
    expect(confirmableErrors(preview({ errors: [mismatch, dup] }))).toEqual([mismatch]);
  });

  it('warns when the date is on or before the closing date', () => {
    expect(onOrBeforeClosing('2025-12-31', '2025-12-31')).toBe(true);
    expect(onOrBeforeClosing('2025-12-30', '2025-12-31')).toBe(true);
    expect(onOrBeforeClosing('2026-01-01', '2025-12-31')).toBe(false);
    expect(onOrBeforeClosing('2026-01-01', null)).toBe(false);
  });
});
