import { Account } from '@/modules/Accounts/models/Account.model';
import { ItemsEntriesService } from './ItemsEntries.service';

const validate = (
  accountType: string,
  field: 'sellAccountId' | 'costAccountId',
  inventory: boolean,
) => {
  const account = Object.assign(new Account(), { id: 7, accountType });
  const items = { where: async () => (inventory ? [{ id: 3 }] : []) };
  const service = new ItemsEntriesService(
    (() => ({ query: () => ({ whereIn: () => items }) })) as any,
    (() => ({})) as any,
    (() => ({ query: () => ({ whereIn: async () => [account] }) })) as any,
    null as any,
  );
  return service.validateEntriesItemOrAccount(
    [{ index: 1, itemId: 3, quantity: 1, rate: 10, [field]: 7 }] as any,
    field,
    'USD',
  );
};

describe('ItemsEntriesService line accounts', () => {
  it.each([
    ['tax-payable', 'sellAccountId', false],
    ['fixed-asset', 'costAccountId', false],
    ['income', 'sellAccountId', true],
    ['cost-of-goods-sold', 'costAccountId', true],
  ] as const)('accepts %s as %s (inventory: %s)', async (type, field, inv) => {
    await expect(validate(type, field, inv)).resolves.toBeUndefined();
  });

  it.each([
    ['accounts-receivable', 'sellAccountId', false],
    ['accounts-payable', 'costAccountId', false],
    ['tax-payable', 'sellAccountId', true],
    ['fixed-asset', 'costAccountId', true],
  ] as const)('refuses %s as %s (inventory: %s)', async (type, field, inv) => {
    await expect(validate(type, field, inv)).rejects.toMatchObject({
      errorType: 'ENTRIES_ACCOUNT_TYPE_INVALID',
    });
  });
});

describe('ItemsEntriesService negative stock lines', () => {
  const validateLine = (line: object, inventory = true) => {
    const items = { where: async () => (inventory ? [{ id: 3 }] : []) };
    const service = new ItemsEntriesService(
      (() => ({ query: () => ({ whereIn: () => items }) })) as any,
      (() => ({})) as any,
      (() => ({ query: () => ({ whereIn: async () => [] }) })) as any,
      null as any,
    );
    // No account on the line: the item's own account is used later.
    return service.validateEntriesItemOrAccount(
      [{ index: 1, itemId: 3, quantity: 1, rate: 10, ...line }] as any,
      'costAccountId',
      'USD',
    );
  };

  it.each([
    ['rate', { rate: -10 }],
    ['quantity', { quantity: -1 }],
    ['quantity and rate', { quantity: -1, rate: -10 }],
    ['discounted amount', { discount: 11, discountType: 'amount' }],
  ])('refuses an inventory item with a negative %s', async (_label, line) => {
    await expect(validateLine(line)).rejects.toMatchObject({
      errorType: 'ENTRIES_INVENTORY_ITEM_NEGATIVE',
    });
  });

  it('accepts other negative lines and positive or zero stock lines', async () => {
    await expect(validateLine({ rate: -10 }, false)).resolves.toBeUndefined();
    await expect(validateLine({})).resolves.toBeUndefined();
    await expect(validateLine({ rate: 0 })).resolves.toBeUndefined();
  });
});

describe('ItemsEntriesService line account currency', () => {
  const validateCurrency = (accountCurrency: string, field: string) => {
    const account = Object.assign(new Account(), {
      id: 7,
      accountType: 'bank',
      currencyCode: accountCurrency,
    });
    const service = new ItemsEntriesService(
      (() => ({})) as any,
      (() => ({})) as any,
      (() => ({ query: () => ({ whereIn: async () => [account] }) })) as any,
      { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
    );
    return service.validateEntriesItemOrAccount(
      [{ index: 1, description: 'x', quantity: 1, rate: 1, [field]: 7 }] as any,
      field as any,
      'EUR',
    );
  };

  it.each(['sellAccountId', 'costAccountId'])(
    'takes the document and the home currency only (%s)',
    async (field) => {
      await expect(validateCurrency('EUR', field)).resolves.toBeUndefined();
      await expect(validateCurrency('USD', field)).resolves.toBeUndefined();
      await expect(validateCurrency('GBP', field)).rejects.toMatchObject({
        errorType: 'ENTRIES_ACCOUNT_CURRENCY_INVALID',
      });
    },
  );
});
