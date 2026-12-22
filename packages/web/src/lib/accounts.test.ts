import { describe, expect, it } from 'vitest';
import type { Account } from '@/data/types';
import {
  accountTree,
  accountTypeLabel,
  categoryAccountOptions,
  filterAccounts,
  lineAccountAllowed,
  parentChoices,
} from './accounts';

const acc = (id: string, name: string, accountType: string, extra: Partial<Account> = {}): Account => ({
  id,
  name,
  code: '',
  accountType,
  detailType: null,
  parentId: null,
  description: '',
  active: true,
  balance: null,
  balanceSheet: false,
  system: false,
  ...extra,
});

describe('accountTypeLabel', () => {
  it('maps engine types to the QBO account type (spec 8)', () => {
    expect(accountTypeLabel('cash')).toBe('Bank');
    expect(accountTypeLabel('bank')).toBe('Bank');
    expect(accountTypeLabel('tax-payable')).toBe('Other Current Liabilities');
    expect(accountTypeLabel('non-current-asset')).toBe('Other Assets');
    expect(accountTypeLabel('expense')).toBe('Expenses');
    expect(accountTypeLabel('unknown-type')).toBe('unknown-type');
  });
});

describe('accountTree', () => {
  const list = [
    acc('9', 'Rent', 'expense'),
    acc('3', 'Fuel', 'expense', { parentId: '2' }),
    acc('1', 'Checking', 'bank', { code: '1000' }),
    acc('2', 'Vehicle', 'expense'),
    acc('4', 'Diesel', 'expense', { parentId: '3' }),
    acc('5', 'Cash on hand', 'cash', { code: '900' }),
  ];

  it('orders by QBO group, then parent before sub-accounts, with depth and full name', () => {
    const rows = accountTree(list);
    expect(rows.map((r) => [r.name, r.depth])).toEqual([
      ['Cash on hand', 0],
      ['Checking', 0],
      ['Rent', 0],
      ['Vehicle', 0],
      ['Fuel', 1],
      ['Diesel', 2],
    ]);
    expect(rows.find((r) => r.id === '4')!.fullName).toBe('Vehicle:Fuel:Diesel');
  });

  it('shows a sub-account whose parent is filtered out at the top level, keeping its full name', () => {
    const rows = accountTree([list[1]!], list);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.depth).toBe(0);
    expect(rows[0]!.fullName).toBe('Vehicle:Fuel');
  });

  it('survives a parent cycle', () => {
    const rows = accountTree([
      acc('a', 'A', 'expense', { parentId: 'b' }),
      acc('b', 'B', 'expense', { parentId: 'a' }),
    ]);
    expect(rows.length).toBeLessThanOrEqual(2);
  });
});

describe('parentChoices', () => {
  const list = [
    acc('2', 'Vehicle', 'expense'),
    acc('3', 'Fuel', 'expense', { parentId: '2' }),
    acc('4', 'Diesel', 'expense', { parentId: '3' }),
    acc('5', 'Rent', 'expense', { active: false }),
    acc('1', 'Checking', 'bank'),
  ];
  it('offers active accounts of the same type', () => {
    expect(parentChoices(list, 'expense', null).map((a) => a.id)).toEqual(['2', '3', '4']);
  });
  it('never offers the account itself or its sub-accounts', () => {
    expect(parentChoices(list, 'expense', '3').map((a) => a.id)).toEqual(['2']);
  });
});

describe('filterAccounts', () => {
  const rows = accountTree([
    acc('1', 'Checking', 'bank', { code: '1000' }),
    acc('2', 'Old savings', 'bank', { active: false }),
  ]);
  it('filters by status', () => {
    expect(filterAccounts(rows, { status: 'active', search: '' }).map((r) => r.id)).toEqual(['1']);
    expect(filterAccounts(rows, { status: 'inactive', search: '' }).map((r) => r.id)).toEqual(['2']);
    expect(filterAccounts(rows, { status: 'all', search: '' })).toHaveLength(2);
  });
  it('searches name and number', () => {
    expect(filterAccounts(rows, { status: 'all', search: '100' }).map((r) => r.id)).toEqual(['1']);
    expect(filterAccounts(rows, { status: 'all', search: 'sav' }).map((r) => r.id)).toEqual(['2']);
  });
});

describe('line category accounts', () => {
  const all = [
    acc('chk', 'Checking', 'bank'),
    acc('sav', 'Savings', 'bank'),
    acc('ar', 'Receivable', 'accounts-receivable'),
    acc('ap', 'Payable', 'accounts-payable'),
    acc('obe', 'Opening', 'equity', { slug: 'opening-balance-equity' }),
    acc('loan', 'Truck loan', 'long-term-liability'),
    acc('sup', 'Supplies', 'expense'),
    acc('cogs', 'Materials', 'cost-of-goods-sold'),
    acc('old', 'Old rent', 'expense', { active: false }),
  ];
  const options = categoryAccountOptions(all, (a) => lineAccountAllowed(a, 'chk'));

  it('offers every account the server accepts, expense accounts first', () => {
    expect(options.filter((o) => !o.hidden).map((o) => o.value)).toEqual(['cogs', 'sup', 'sav', 'loan']);
  });

  it('keeps the others as hidden options, so a saved line still shows its account name', () => {
    expect(options.filter((o) => o.hidden).map((o) => o.value)).toEqual(
      expect.arrayContaining(['chk', 'ar', 'ap', 'obe', 'old']),
    );
    expect(options.find((o) => o.value === 'old')!.label).toBe('Old rent');
    expect(options).toHaveLength(all.length);
  });
});
