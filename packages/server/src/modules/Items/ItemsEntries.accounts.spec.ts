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
  );
  return service.validateEntriesItemOrAccount(
    [{ index: 1, itemId: 3, quantity: 1, rate: 10, [field]: 7 }] as any,
    field,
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
