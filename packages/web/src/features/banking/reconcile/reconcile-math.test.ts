import { describe, expect, it } from 'vitest';
import type { ReconcileRow } from '@/data/banking/types';
import {
  carryTicks,
  checkedKeys,
  clearedTotals,
  isReconcilable,
  pickedAccountId,
  sideLabels,
} from './reconcile-math';

const row = (key: string, payment: number, deposit: number) => ({ key, payment, deposit }) as ReconcileRow;
const rows = [row('a', 5_000, 0), row('b', 0, 2_000), row('c', 900, 0)];
const checked = new Set(['a', 'b']);

describe('clearedTotals', () => {
  it('lowers a bank balance by payments and raises it by deposits', () => {
    expect(clearedTotals(rows, checked, 10_000, 'bank').cleared).toBe(7_000);
  });

  it('raises the amount owed on a card by charges and lowers it by payments and credits', () => {
    expect(clearedTotals(rows, checked, 10_000, 'credit-card')).toEqual({
      payments: 5_000,
      deposits: 2_000,
      paymentsCount: 1,
      depositsCount: 1,
      cleared: 13_000,
    });
  });
});

describe('checkedKeys', () => {
  it('names the ledger row, so one row of a voided pair can be ticked alone', () => {
    const pair = ['1', '2'].map((id) => ({
      ...row(`BankDeposit:7:1:${id}`, 0, 2_000),
      referenceType: 'BankDeposit',
      referenceId: '7',
      index: 1,
      accountTransactionId: id,
    }));
    expect(checkedKeys(pair, new Set(['BankDeposit:7:1:2']))).toEqual([
      { referenceType: 'BankDeposit', referenceId: '7', index: 1, accountTransactionId: '2' },
    ]);
  });
});

describe('account choice', () => {
  it('offers bank and card accounts, not cash', () => {
    expect(['bank', 'credit-card', 'cash'].map((accountType) => isReconcilable({ accountType }))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('falls back to the first account when the picked one is not on offer', () => {
    const offered = [{ id: '1' }, { id: '2' }];
    expect(pickedAccountId(offered, '2')).toBe('2');
    expect(pickedAccountId(offered, '9')).toBe('1');
    expect(pickedAccountId(undefined, '9')).toBe('9');
    expect(pickedAccountId([], '9')).toBe('');
  });

  it('names the sides of a card', () => {
    expect(sideLabels('credit-card')).toMatchObject({
      payments: 'Charges',
      deposits: 'Payments and credits',
    });
  });
});

describe('carryTicks', () => {
  const line = (id: string, deposit: number, { payment = 0, index = 1, doc = '7' } = {}) => ({
    ...row(`Expense:${doc}:${index}:${id}`, payment, deposit),
    referenceType: 'Expense',
    referenceId: doc,
    index,
    accountTransactionId: id,
  });
  const carry = (before: ReconcileRow[], after: ReconcileRow[], ticked = before) => {
    const res = carryTicks(before, after, new Set(ticked.map((r) => r.key)));
    return {
      ids: after.filter((r) => res.checked.has(r.key)).map((r) => r.accountTransactionId),
      changed: res.changed,
    };
  };
  const other = line('9', 500, { doc: '8' });

  it('moves the tick to the new row of an edited document', () => {
    expect(carry([line('1', 2_000), other], [line('2', 2_000), other])).toEqual({
      ids: ['2', '9'],
      changed: false,
    });
  });

  it('reports an edit that changed the amount', () => {
    expect(carry([line('1', 2_000)], [line('2', 2_500)])).toEqual({ ids: ['2'], changed: true });
  });

  it('keeps the ticks of an edited document with several lines, line by line', () => {
    const before = [line('1', 100), line('2', 200, { index: 2 })];
    const after = [line('3', 100), line('4', 200, { index: 2 })];
    expect(carry(before, after, [before[1]!])).toEqual({ ids: ['4'], changed: false });
  });

  it('drops the tick when a void added a row, even after an edit', () => {
    const reversal = line('3', 0, { payment: 2_000 });
    expect(carry([line('1', 2_000)], [line('1', 2_000), reversal])).toEqual({ ids: [], changed: true });
    expect(carry([line('1', 2_000)], [line('2', 2_000), reversal])).toEqual({ ids: [], changed: true });
  });

  it('drops the tick of a removed line and never ticks a row the user left open', () => {
    const before = [line('1', 100), line('2', 200, { index: 2 })];
    expect(carry(before, [before[0]!], [before[1]!])).toEqual({ ids: [], changed: true });
  });

  it('keeps both ticks of a voided pair, and says nothing about rows that were not ticked', () => {
    const pair = [line('1', 2_000), line('2', 0, { payment: 2_000 })];
    expect(carry(pair, [...pair, other])).toEqual({ ids: ['1', '2'], changed: false });
    expect(carry(pair, [], [])).toEqual({ ids: [], changed: false });
  });
});
