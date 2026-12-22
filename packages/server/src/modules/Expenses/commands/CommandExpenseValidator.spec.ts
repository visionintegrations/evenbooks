import { Account } from '@/modules/Accounts/models/Account.model';
import { CommandExpenseValidator } from './CommandExpenseValidator.service';
import { ExpenseGL } from '../subscribers/ExpenseGL';

const account = (id: number, accountType: string) =>
  Object.assign(new Account(), { id, accountType });

describe('CommandExpenseValidator.validateExpensesAccountsType', () => {
  const validator = new CommandExpenseValidator();

  it.each([
    'expense',
    'long-term-liability',
    'other-current-liability',
    'fixed-asset',
    'equity',
    'credit-card',
  ])('accepts a line on a %s account', (type) => {
    expect(() =>
      validator.validateExpensesAccountsType([account(2, type)], 1),
    ).not.toThrow();
  });

  it.each(['accounts-receivable', 'accounts-payable'])(
    'refuses a line on a %s account',
    (type) => {
      expect(() =>
        validator.validateExpensesAccountsType([account(2, type)], 1),
      ).toThrow();
    },
  );

  it('refuses a line on Opening Balance Equity', () => {
    const equity = account(2, 'equity');
    equity.slug = 'opening-balance-equity';
    expect(() => validator.validateExpensesAccountsType([equity], 1)).toThrow();
  });

  it('refuses a line on the paying account itself', () => {
    expect(() =>
      validator.validateExpensesAccountsType([account(1, 'bank')], 1),
    ).toThrow();
  });
});

describe('ExpenseGL with a negative line', () => {
  it('credits the withholding account and stays balanced', () => {
    const entries = new ExpenseGL({
      id: 1,
      exchangeRate: 1,
      localAmount: 80,
      paymentAccountId: 1,
      categories: [
        { expenseAccountId: 2, amount: 100 },
        { expenseAccountId: 3, amount: -20 },
      ],
    } as any).getExpenseGLEntries();

    expect(entries.map((e) => [e.accountId, e.debit, e.credit])).toEqual([
      [1, 0, 80],
      [2, 100, 0],
      [3, 0, 20],
    ]);
  });
});
