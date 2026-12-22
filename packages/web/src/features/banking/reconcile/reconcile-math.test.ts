import { describe, expect, it } from 'vitest';
import type { ReconcileRow } from '@/data/banking/types';
import { checkedKeys, clearedTotals, isReconcilable, pickedAccountId, sideLabels } from './reconcile-math';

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
