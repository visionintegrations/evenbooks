import { Ledger } from './Ledger';
import { LedgerContactsBalanceStorage } from './LedgerContactStorage.service';

/**
 * Evenbooks: `contacts.balance` must return to its start after a revert. The
 * write-off GL signs its A/R line by the write-off account's normal side, while
 * the revert reads the A/R account's, so writing off to a credit-normal account
 * and cancelling drifted the customer balance by twice the amount.
 */
describe('LedgerContactsBalanceStorage: balance follows the A/R or A/P normal', () => {
  const build = (accountNormal: string) => {
    let cents = 0;
    const storage = new LedgerContactsBalanceStorage(
      { getTenant: async () => ({ metadata: { baseCurrency: 'USD' } }) } as any,
      (() => ({
        query: () => ({
          findById: async () => ({ id: 5, currencyCode: 'USD' }),
        }),
      })) as any,
      (() => ({
        query: () => ({ whereIn: async () => [{ id: 1, accountNormal }] }),
      })) as any,
    );
    (storage as any).changeContactBalance = async (_id: number, v: number) => {
      cents += Math.round(v * 100);
    };
    return { storage, cents: () => cents };
  };
  const line = (accountNormal: string, debit: number, credit: number) =>
    new Ledger([
      {
        accountId: 1,
        contactId: 5,
        currencyCode: 'USD',
        accountNormal,
        debit,
        credit,
      } as any,
    ]);

  it.each([
    ['A/R write-off to a credit-normal account', 'debit', 'credit', 0, 450],
    ['A/R write-off to an expense account', 'debit', 'debit', 0, 450],
    ['A/P line signed as debit', 'credit', 'debit', 450, 0],
  ])('%s', async (_name, normal, posted, debit, credit) => {
    const { storage, cents } = build(normal);
    await storage.saveContactsBalance(line(posted, debit, credit));
    expect(cents()).toBe(-45000);

    // Cancel: revert the stored row (normal read from the account).
    await storage.saveContactsBalance(line(normal, debit, credit).reverse());
    expect(cents()).toBe(0);
  });
});
