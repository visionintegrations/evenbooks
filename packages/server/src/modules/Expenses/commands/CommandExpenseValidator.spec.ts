import { Account } from '@/modules/Accounts/models/Account.model';
import { CommandExpenseValidator } from './CommandExpenseValidator.service';
import { ExpenseGL } from '../subscribers/ExpenseGL';

const account = (id: number, accountType: string) =>
  Object.assign(new Account(), { id, accountType });

describe('CommandExpenseValidator.validateExpensesAccountsType', () => {
  const validator = new CommandExpenseValidator(null as any);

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

describe('CommandExpenseValidator with negative lines', () => {
  const validator = new CommandExpenseValidator(null as any);
  const dto = (...categories: object[]) => ({ categories }) as any;

  it.each([[[100, -100]], [[50, -80]], [[0.1, 0.2, -0.3]]])(
    'refuses a total that is not above zero: %j',
    (amounts) => {
      expect(() =>
        validator.validateCategoriesNotEqualZero(
          dto(...amounts.map((amount) => ({ amount }))),
        ),
      ).toThrow();
    },
  );

  it('accepts withholding lines while the total stays above zero', () => {
    expect(() =>
      validator.validateCategoriesNotEqualZero(
        dto({ amount: 100 }, { amount: -20 }),
      ),
    ).not.toThrow();
  });

  it.each([
    ['expense', 10, false],
    ['expense', -10, true],
    ['long-term-liability', 10, true],
  ])('landed cost on a %s line of %d: refused %s', (type, amount, refused) => {
    const run = () =>
      validator.validateLandedCostCategories(
        dto({ expenseAccountId: 2, amount, landedCost: true }),
        [account(2, type)],
      );
    if (refused) expect(run).toThrow();
    else expect(run).not.toThrow();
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

describe('CommandExpenseValidator line account currency', () => {
  const validate = (accountCurrency: string, currencyCode?: string) =>
    new CommandExpenseValidator({
      getTenantMetadata: async () => ({ baseCurrency: 'USD' }),
    } as any).validateExpensesAccountsCurrency(
      [{ currencyCode: accountCurrency }] as any,
      currencyCode,
    );

  it('takes the expense and the home currency only', async () => {
    await expect(validate('EUR', 'EUR')).resolves.toBeUndefined();
    await expect(validate('USD', 'EUR')).resolves.toBeUndefined();
    await expect(validate('USD')).resolves.toBeUndefined();
    for (const currencyCode of ['USD', 'GBP', undefined]) {
      await expect(validate('EUR', currencyCode)).rejects.toMatchObject({
        errorType: 'EXPENSE_ACCOUNT_CURRENCY_INVALID',
      });
    }
  });
});
