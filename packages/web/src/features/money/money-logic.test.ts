import { describe, expect, it } from 'vitest';
import type { UndepositedItem } from '@/data/money/types';
import type { Account } from '@/data/types';
import { newCategoryRow } from '@/features/expenses/purchase-lines';
import { cardCreditProblems, cardCreditTotal, toCardCreditInput } from './card-credit-logic';
import {
  depositProblems,
  depositTotals,
  fundsAccountAllowed,
  newFundsRow,
  selectAllState,
  selectedTotal,
  toDepositInput,
  toggleAll,
} from './deposit-selection';
import { toTransferInput, transferAccounts, transferProblems } from './transfer-logic';

const item = (id: string, amount: number, date = '2026-12-01'): UndepositedItem => ({
  type: 'payment_received',
  id,
  key: `payment_received:${id}`,
  date,
  number: id,
  referenceNo: '',
  customerId: 'c1',
  customerName: 'Lakeside Studio',
  amount,
});

const acct = (id: string, accountType: string, active = true): Account => ({
  id,
  name: id,
  code: '',
  accountType,
  detailType: null,
  parentId: null,
  description: '',
  active,
  balance: 0,
  balanceSheet: true,
  system: false,
});

describe('bank deposit selection', () => {
  const items = [item('1', 10_010), item('2', 20_020), item('3', 30)];

  it('totals the ticked payments in integer cents', () => {
    expect(selectedTotal(items, new Set(['payment_received:1', 'payment_received:3']))).toBe(10_040);
    expect(selectedTotal(items, new Set())).toBe(0);
  });

  it('select all ticks everything, and clears when everything is ticked', () => {
    expect(selectAllState(items, new Set())).toBe(false);
    expect(selectAllState(items, new Set(['payment_received:2']))).toBe('indeterminate');
    const all = toggleAll(items, new Set(['payment_received:2']));
    expect(all.size).toBe(3);
    expect(selectAllState(items, all)).toBe(true);
    expect(toggleAll(items, all).size).toBe(0);
  });

  it('total = ticked payments + other funds - cash back, with no float drift', () => {
    const rows = [
      { ...newFundsRow(), accountId: 'a', amount: '0.10' },
      { ...newFundsRow(), accountId: 'a', amount: '0.20' },
      { ...newFundsRow(), accountId: 'a', amount: '-0.05' },
    ];
    expect(depositTotals(items, new Set(['payment_received:1']), rows, '50')).toEqual({
      items: 10_010,
      funds: 25,
      cashBack: 5_000,
      total: 5_035,
    });
  });

  it('needs an account, something to deposit and a positive total', () => {
    const base = {
      depositAccountId: '',
      depositDate: '2026-12-14',
      items,
      selected: new Set<string>(),
      rows: [newFundsRow()],
      cashBackAccountId: '',
      cashBackAmount: '',
    };
    expect(depositProblems(base)).toEqual({
      depositAccountId: 'Choose the account the money goes into',
      items: 'Tick a payment or add funds to deposit',
    });
    const cashBackTooBig = {
      ...base,
      depositAccountId: 'bank',
      selected: new Set(['payment_received:3']),
      cashBackAccountId: 'petty',
      cashBackAmount: '1.00',
    };
    expect(depositProblems(cashBackTooBig)).toEqual({ total: 'The deposit total must be more than zero' });
  });

  it('checks added lines, cash back and the deposit date', () => {
    const errs = depositProblems({
      depositAccountId: 'bank',
      depositDate: '2026-11-30',
      items,
      selected: new Set(['payment_received:1']),
      rows: [{ ...newFundsRow(), description: 'Refund' }, newFundsRow()],
      cashBackAccountId: '',
      cashBackAmount: '5',
    });
    expect(errs.lines).toBe('Choose an account on line 1. Enter an amount on line 1');
    expect(errs.cashBack).toBe('Choose the account the cash back comes from');
    expect(errs.depositDate).toBe('The deposit date can’t be before a payment in it');
  });

  it('builds the input from ticked items and used lines only', () => {
    const input = toDepositInput({
      depositAccountId: 'bank',
      depositDate: '2026-12-14',
      referenceNo: ' D-7 ',
      memo: '',
      items,
      selected: new Set(['payment_received:2']),
      rows: [
        { ...newFundsRow(), receivedFromId: 'v1', accountId: 'inc', paymentMethod: 'Cash', amount: '12.5' },
        newFundsRow(),
      ],
      cashBackAccountId: 'petty',
      cashBackAmount: '',
      cashBackMemo: 'ignored',
    });
    expect(input).toEqual({
      depositAccountId: 'bank',
      depositDate: '2026-12-14',
      referenceNo: 'D-7',
      memo: '',
      items: [{ type: 'payment_received', id: '2' }],
      lines: [
        {
          receivedFromId: 'v1',
          accountId: 'inc',
          description: '',
          paymentMethod: 'Cash',
          referenceNo: '',
          amount: 1_250,
        },
      ],
      cashBackAccountId: null,
      cashBackAmount: 0,
      cashBackMemo: '',
    });
  });

  it('keeps A/R, A/P, Undeposited Funds and the deposit account off added lines', () => {
    expect(fundsAccountAllowed(acct('inc', 'income'), 'bank', 'uf')).toBe(true);
    expect(fundsAccountAllowed(acct('ar', 'accounts-receivable'), 'bank', 'uf')).toBe(false);
    expect(fundsAccountAllowed(acct('ap', 'accounts-payable'), 'bank', 'uf')).toBe(false);
    expect(fundsAccountAllowed(acct('uf', 'cash'), 'bank', 'uf')).toBe(false);
    expect(fundsAccountAllowed(acct('bank', 'bank'), 'bank', 'uf')).toBe(false);
  });
});

describe('transfer and pay down credit card', () => {
  const accounts = [
    acct('chk', 'bank'),
    acct('sav', 'bank'),
    acct('petty', 'cash'),
    acct('uf', 'cash'),
    acct('card', 'credit-card'),
    acct('old', 'bank', false),
    acct('rent', 'expense'),
  ];
  const ids = (list: Account[]) => list.map((a) => a.id);

  it('offers active bank, cash and card accounts for a transfer, never Undeposited Funds', () => {
    expect(ids(transferAccounts(accounts, 'transfer', 'from', 'uf'))).toEqual([
      'chk',
      'sav',
      'petty',
      'card',
    ]);
  });

  it('pay down: from bank or cash, to a credit card', () => {
    expect(ids(transferAccounts(accounts, 'pay_down_credit_card', 'from', 'uf'))).toEqual([
      'chk',
      'sav',
      'petty',
    ]);
    expect(ids(transferAccounts(accounts, 'pay_down_credit_card', 'to', 'uf'))).toEqual(['card']);
  });

  it('blocks from = to, a missing account and a non-positive amount', () => {
    const base = { kind: 'transfer' as const, date: '2026-12-14', memo: '' };
    expect(transferProblems({ ...base, fromAccountId: 'chk', toAccountId: 'chk', amountText: '10' })).toEqual(
      {
        toAccountId: 'The two accounts must be different',
      },
    );
    expect(transferProblems({ ...base, fromAccountId: '', toAccountId: 'sav', amountText: '0' })).toEqual({
      fromAccountId: 'Choose an account to move money from',
      amount: 'Enter an amount more than zero',
    });
    expect(
      transferProblems({
        ...base,
        kind: 'pay_down_credit_card',
        fromAccountId: 'chk',
        toAccountId: '',
        amountText: 'x',
      }),
    ).toEqual({
      toAccountId: 'Choose the credit card you are paying',
      amount: 'Enter an amount more than zero',
    });
  });

  it('rounds the amount to whole cents for the engine', () => {
    expect(
      toTransferInput({
        kind: 'pay_down_credit_card',
        date: '2026-12-14',
        fromAccountId: 'chk',
        toAccountId: 'card',
        amountText: '$1,234.565',
        memo: ' card ',
      }),
    ).toEqual({
      kind: 'pay_down_credit_card',
      date: '2026-12-14',
      fromAccountId: 'chk',
      toAccountId: 'card',
      amount: 123_457,
      memo: 'card',
    });
  });
});

describe('credit card credit', () => {
  const row = (accountId: string, amount: string, description = '') => ({
    ...newCategoryRow(),
    accountId,
    amount,
    description,
  });

  it('totals category lines in cents', () => {
    expect(cardCreditTotal([row('a', '0.10'), row('b', '0.20'), newCategoryRow()])).toBe(30);
  });

  it('needs a card, a date and a category line with a positive total', () => {
    expect(cardCreditProblems({ cardAccountId: '', creditDate: '', rows: [newCategoryRow()] })).toEqual({
      cardAccountId: 'Choose the credit card account',
      creditDate: 'Enter the date of the credit',
      lines: 'Add at least one category or item line',
    });
    expect(
      cardCreditProblems({ cardAccountId: 'card', creditDate: '2026-12-14', rows: [row('a', '0')] }),
    ).toEqual({
      lines: 'The total must be more than zero',
    });
  });

  it('refuses a category line on the card account itself', () => {
    expect(
      cardCreditProblems({ cardAccountId: 'card', creditDate: '2026-12-14', rows: [row('card', '5')] }).lines,
    ).toBe('A category line can’t use the credit card account itself');
  });

  it('builds the input from used lines only', () => {
    expect(
      toCardCreditInput({
        cardAccountId: 'card',
        creditDate: '2026-12-14',
        payeeId: '',
        referenceNo: 'RF',
        memo: '',
        rows: [row('a', '50', ' Returned '), row('b', '30'), newCategoryRow()],
      }),
    ).toEqual({
      cardAccountId: 'card',
      payeeId: null,
      creditDate: '2026-12-14',
      referenceNo: 'RF',
      memo: '',
      lines: [
        { accountId: 'a', description: 'Returned', amount: 5_000 },
        { accountId: 'b', description: '', amount: 3_000 },
      ],
    });
  });
});
