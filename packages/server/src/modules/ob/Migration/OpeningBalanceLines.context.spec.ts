import { ItemsEntriesService } from '@/modules/Items/ItemsEntries.service';
import {
  allowsOpeningBalanceEquityLines,
  runWithOpeningBalanceLines,
} from './OpeningBalanceLines.context';

const OBE = {
  id: 7,
  slug: 'opening-balance-equity',
  isRootType: () => false,
  isParentType: () => false,
};

const service = () =>
  new ItemsEntriesService(
    (() => ({})) as any,
    (() => ({})) as any,
    (() => ({ query: () => ({ whereIn: async () => [OBE] }) })) as any,
    null as any,
  );

const line = (field: 'sellAccountId' | 'costAccountId') => [
  { index: 1, description: 'Open balance', quantity: 1, rate: 10, [field]: 7 },
];

describe('Opening Balance Equity on transaction lines', () => {
  it('is rejected for normal API invoices and bills', async () => {
    await expect(
      service().validateEntriesItemOrAccount(
        line('sellAccountId') as any,
        'sellAccountId',
        'USD',
      ),
    ).rejects.toMatchObject({ errorType: 'ENTRIES_ACCOUNT_TYPE_INVALID' });
    await expect(
      service().validateEntriesItemOrAccount(
        line('costAccountId') as any,
        'costAccountId',
        'USD',
      ),
    ).rejects.toMatchObject({ errorType: 'ENTRIES_ACCOUNT_TYPE_INVALID' });
    expect(allowsOpeningBalanceEquityLines()).toBe(false);
  });

  it('is accepted only inside the migration import context', async () => {
    await expect(
      runWithOpeningBalanceLines(() =>
        service().validateEntriesItemOrAccount(
          line('sellAccountId') as any,
          'sellAccountId',
          'USD',
        ),
      ),
    ).resolves.toBeUndefined();
    await expect(
      runWithOpeningBalanceLines(() =>
        service().validateEntriesItemOrAccount(
          line('costAccountId') as any,
          'costAccountId',
          'USD',
        ),
      ),
    ).resolves.toBeUndefined();
  });
});
