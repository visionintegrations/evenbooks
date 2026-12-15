import { describe, expect, it } from 'vitest';
import type { Account, BillSummary } from '@/data/types';
import { newCategoryRow, newItemRow } from '@/features/expenses/purchase-lines';
import {
  applicationProblems,
  blankVendorCredit,
  defaultApplication,
  refundAccounts,
  refundInput,
  toVendorCreditInput,
  vendorCreditProblems,
  vendorCreditTotal,
} from './vendor-credit-logic';

const bill = (id: string, balance: number, dueDate: string, vendorId = 'v1'): BillSummary => ({
  id,
  billNo: `B-${id}`,
  vendorId,
  vendorName: 'Harbor Paper',
  billDate: '2026-11-01',
  dueDate,
  total: balance,
  balance,
  paid: 0,
  open: true,
});

describe('vendor credit form', () => {
  it('needs a vendor and a line; totals the grids in cents', () => {
    const v = blankVendorCredit();
    expect(vendorCreditProblems(v)).toMatchObject({ vendorId: 'Choose a vendor' });
    const filled = {
      ...v,
      vendorId: 'v1',
      categories: [{ ...newCategoryRow(), accountId: 'sup', amount: '10.10' }],
      items: [{ ...newItemRow(), productId: 'p1', qty: '3', rate: '0.10' }],
    };
    expect(vendorCreditProblems(filled)).toEqual({});
    expect(vendorCreditTotal(filled)).toBe(1_040);
  });

  it('maps to the input: header class per transaction, account name as a blank description, no location when off', () => {
    const v = {
      ...blankVendorCredit('v1'),
      refNo: ' R-9 ',
      locationId: 'l1',
      headerClassId: 'c1',
      categories: [{ ...newCategoryRow(), accountId: 'sup', amount: '25' }],
      items: [],
    };
    expect(
      toVendorCreditInput(v, {
        perTransactionClass: true,
        locationsOn: false,
        accountName: () => 'Supplies',
      }),
    ).toMatchObject({
      vendorId: 'v1',
      refNo: 'R-9',
      locationId: null,
      categoryLines: [{ accountId: 'sup', description: 'Supplies', amount: 2_500, classId: 'c1' }],
      itemLines: [],
    });
  });

  it('applies the credit to the vendor’s oldest bills first, up to what is left', () => {
    const bills = [
      bill('2', 3_000, '2026-12-20'),
      bill('1', 4_000, '2026-12-10'),
      bill('9', 100, '2026-01-01', 'v2'),
    ];
    expect(defaultApplication(bills, 'v1', 5_000)).toEqual({ '1': 4_000, '2': 1_000 });
    expect(applicationProblems({ '1': 4_000, '2': 1_001 }, bills, 5_000)).toEqual([
      'The amounts add up to more than the credit left.',
    ]);
    expect(applicationProblems({ '1': 4_001 }, bills, 9_000)).toEqual([
      'Bill B-1: the amount is more than its open balance.',
    ]);
    expect(applicationProblems({ '1': null }, bills, 9_000)).toEqual(['Bill B-1: enter a valid amount.']);
    expect(applicationProblems({}, bills, 9_000)).toEqual(['Enter an amount for at least one bill.']);
    expect(applicationProblems({ '1': 4_000 }, bills, 5_000)).toEqual([]);
  });

  it('refunds go into bank or cash accounts only, never Undeposited Funds, and not above the credit left', () => {
    const acc = (id: string, accountType: string, active = true) =>
      ({ id, name: id, accountType, active, balance: 0 }) as unknown as Account;
    const accounts = [
      acc('chk', 'bank'),
      acc('card', 'credit-card'),
      acc('uf', 'cash'),
      acc('box', 'cash'),
      acc('old', 'bank', false),
    ];
    expect(refundAccounts(accounts, new Set(['uf'])).map((a) => a.id)).toEqual(['box', 'chk']);
    const draft = {
      accountId: 'chk',
      date: '2026-12-15',
      amount: '12.50',
      referenceNo: ' D-1 ',
      description: '',
    };
    expect(refundInput(draft, 1_250).input).toEqual({
      accountId: 'chk',
      date: '2026-12-15',
      amount: 1_250,
      referenceNo: 'D-1',
      description: '',
    });
    expect(refundInput(draft, 1_249).errors.amount).toBe('The refund is more than the credit left');
    expect(refundInput({ ...draft, accountId: '', amount: '0' }, 1_250).errors).toMatchObject({
      accountId: expect.any(String),
      amount: 'Enter the amount refunded',
    });
  });
});
