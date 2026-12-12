import { ACCOUNT_TYPES } from '@/modules/Accounts/Accounts.constants';
import {
  AccountsData,
  OtherExpensesAccount,
  TaxPayableAccount,
  UnearnedRevenueAccount,
  PrepardExpenses,
  StripeClearingAccount,
  DiscountExpenseAccount,
  PurchaseDiscountAccount,
  OtherChargesAccount,
} from '@/database/tenant/seeds/data/accounts';
import { Account } from '@/modules/Accounts/models/Account.model';
import {
  ACCOUNT_DETAIL_TYPES,
  DEFAULT_DETAIL_TYPE_BY_ACCOUNT_TYPE,
  DEFAULT_DETAIL_TYPE_BY_SLUG,
  getDetailTypesForAccountType,
  isDetailTypeAllowed,
  resolveDefaultDetailType,
} from './AccountDetailTypes.catalogue';
import {
  ACCOUNT_DETAIL_TYPE_ERRORS,
  validateDetailTypeOrThrow,
} from './AccountDetailTypes.validate';
import { planDetailTypeBackfill } from './AccountDetailTypes.backfill';
import { AccountDetailTypesSubscriber } from './AccountDetailTypes.subscriber';

// Seeded accounts plus the system accounts the engine creates on demand.
const defaultAccounts = [
  ...AccountsData,
  OtherExpensesAccount,
  TaxPayableAccount,
  UnearnedRevenueAccount,
  PrepardExpenses,
  StripeClearingAccount,
  DiscountExpenseAccount,
  PurchaseDiscountAccount,
  OtherChargesAccount,
];

const engineTypes: string[] = ACCOUNT_TYPES.map((t) => t.key);

function errorType(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e.errorType;
  }
}

describe('account detail type catalogue', () => {
  it('has unique keys', () => {
    const keys = ACCOUNT_DETAIL_TYPES.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('only maps detail types onto real engine account types', () => {
    for (const d of ACCOUNT_DETAIL_TYPES) {
      for (const t of d.accountTypes) expect(engineTypes).toContain(t);
    }
  });

  it('gives every engine account type at least one detail type and a valid default', () => {
    for (const t of engineTypes) {
      expect(getDetailTypesForAccountType(t).length).toBeGreaterThan(0);
      expect(
        isDetailTypeAllowed(DEFAULT_DETAIL_TYPE_BY_ACCOUNT_TYPE[t], t),
      ).toBe(true);
    }
  });

  it('assigns a valid detail type to every seeded default account', () => {
    for (const a of defaultAccounts) {
      const dt = resolveDefaultDetailType(a.account_type, a.slug);
      expect(isDetailTypeAllowed(dt, a.account_type)).toBe(true);
    }
    // Every slug override is used as given (fits its seeded account's type).
    for (const [slug, dt] of Object.entries(DEFAULT_DETAIL_TYPE_BY_SLUG)) {
      const seeded = defaultAccounts.find((a) => a.slug === slug);
      expect(seeded).toBeDefined();
      expect(resolveDefaultDetailType(seeded.account_type, slug)).toBe(dt);
    }
  });

  it('maps QuickBooks groups onto engine types (Bank <- cash + bank)', () => {
    expect(isDetailTypeAllowed('checking', 'bank')).toBe(true);
    expect(isDetailTypeAllowed('checking', 'cash')).toBe(true);
    expect(isDetailTypeAllowed('checking', 'expense')).toBe(false);
    expect(isDetailTypeAllowed('undeposited_funds', 'cash')).toBe(true);
    expect(isDetailTypeAllowed('sales_tax_payable', 'tax-payable')).toBe(true);
    expect(isDetailTypeAllowed('notes_payable', 'non-current-liability')).toBe(
      true,
    );
  });

  it('maps the equity drawings account to partner distributions', () => {
    expect(resolveDefaultDetailType('equity', 'drawings')).toBe(
      'partner_distributions',
    );
    // The engine seeds owner-drawings as a liability, so it keeps the liability default.
    expect(
      resolveDefaultDetailType('other-current-liability', 'owner-drawings'),
    ).toBe('other_current_liabilities');
  });

  it('falls back to the type default when a slug override does not fit', () => {
    expect(resolveDefaultDetailType('expense', 'saving-bank-account')).toBe(
      'other_business_expenses',
    );
    expect(resolveDefaultDetailType('bank', 'saving-bank-account')).toBe(
      'savings',
    );
    expect(resolveDefaultDetailType('no-such-type', null)).toBeNull();
  });
});

describe('validateDetailTypeOrThrow', () => {
  it('accepts an absent detail type (the default is assigned later)', () => {
    expect(errorType(() => validateDetailTypeOrThrow(undefined, 'bank'))).toBe(
      null,
    );
    expect(errorType(() => validateDetailTypeOrThrow(null, 'bank'))).toBe(null);
    expect(errorType(() => validateDetailTypeOrThrow('', 'bank'))).toBe(null);
  });

  it('accepts an allowed detail type', () => {
    expect(errorType(() => validateDetailTypeOrThrow('savings', 'bank'))).toBe(
      null,
    );
  });

  it('rejects an unknown detail type', () => {
    expect(errorType(() => validateDetailTypeOrThrow('nope', 'bank'))).toBe(
      ACCOUNT_DETAIL_TYPE_ERRORS.NOT_FOUND,
    );
  });

  it('rejects a detail type of another account type', () => {
    expect(errorType(() => validateDetailTypeOrThrow('travel', 'bank'))).toBe(
      ACCOUNT_DETAIL_TYPE_ERRORS.NOT_ALLOWED,
    );
  });
});

describe('planDetailTypeBackfill', () => {
  it('groups accounts by their default detail type and skips unknown types', () => {
    const plan = planDetailTypeBackfill([
      { id: 1, slug: 'bank-account', account_type: 'bank' },
      { id: 2, slug: 'saving-bank-account', account_type: 'bank' },
      { id: 3, slug: 'my-checking', account_type: 'bank' },
      { id: 4, slug: 'x', account_type: 'unknown' },
    ]);
    expect(plan.get('checking')).toEqual([1, 3]);
    expect(plan.get('savings')).toEqual([2]);
    expect([...plan.values()].flat()).not.toContain(4);
  });

  it('reads camel-cased rows (the tenant knex maps column names to camelCase)', () => {
    const plan = planDetailTypeBackfill([
      { id: 9, slug: 'retained-earnings', accountType: 'equity' },
    ]);
    expect(plan.get('retained_earnings')).toEqual([9]);
  });
});

describe('AccountDetailTypesSubscriber', () => {
  function makeSubscriber() {
    return { sub: new AccountDetailTypesSubscriber() };
  }

  it('rejects a mismatched detail type on create', async () => {
    const { sub } = makeSubscriber();
    await expect(
      sub.validateOnCreating({
        accountDTO: { accountType: 'expense', detailType: 'checking' },
        trx: null,
      }),
    ).rejects.toMatchObject({
      errorType: ACCOUNT_DETAIL_TYPE_ERRORS.NOT_ALLOWED,
    });
  });

  it('validates on edit against the stored account type and defaults an explicit null', async () => {
    const { sub } = makeSubscriber();
    await expect(
      sub.validateOnEditing({
        oldAccount: { accountType: 'bank', slug: 'b' } as never,
        accountDTO: { accountType: 'bank', detailType: 'travel' } as never,
      }),
    ).rejects.toMatchObject({
      errorType: ACCOUNT_DETAIL_TYPE_ERRORS.NOT_ALLOWED,
    });

    const dto = { accountType: 'bank', detailType: null } as never as {
      detailType: string | null;
    };
    await sub.validateOnEditing({
      oldAccount: { accountType: 'bank', slug: 'b' } as never,
      accountDTO: dto as never,
    });
    expect(dto.detailType).toBe('checking');

    const blank = { accountType: 'bank', detailType: '' } as never as {
      detailType: string | null;
    };
    await sub.validateOnEditing({
      oldAccount: { accountType: 'bank', slug: 'b' } as never,
      accountDTO: blank as never,
    });
    expect(blank.detailType).toBe('checking');
  });
});

describe('Account model insert hook', () => {
  it('fills the default detail type on insert when none is given', async () => {
    const account = Account.fromJson({
      accountType: 'bank',
      slug: 'saving-bank-account',
    } as never);
    await account.$beforeInsert({} as never);
    expect(account.detailType).toBe('savings');
  });

  it('keeps an explicit detail type on insert', async () => {
    const account = Account.fromJson({
      accountType: 'bank',
      slug: 'x',
      detailType: 'money_market',
    } as never);
    await account.$beforeInsert({} as never);
    expect(account.detailType).toBe('money_market');
  });
});
