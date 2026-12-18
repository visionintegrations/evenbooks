import { Ledger } from './Ledger';
import { LedegrAccountsStorage } from './LedgetAccountStorage.service';

/**
 * Evenbooks: `accounts.amount` must equal the ledger after an edit. The GL
 * builders hard-code a normal side per line (a bill line is always 'debit'),
 * while the revert reads it from the account, so a bill line on a
 * credit-normal account (Opening Balance Equity) drifted on every edit.
 */
describe('LedegrAccountsStorage: cached balance follows the account normal', () => {
  const build = (accountNormal: string) => {
    let cents = 0;
    const storage = new LedegrAccountsStorage(
      { getTenant: async () => ({ metadata: { baseCurrency: 'USD' } }) } as any,
      { getDependencyGraph: async () => ({ dependantsOf: () => [] }) } as any,
      (() => ({
        query: () => ({
          findById: async () => ({ id: 1, currencyCode: 'USD', accountNormal }),
        }),
      })) as any,
    );
    (storage as any).saveAccountBalance = async (_id: number, v: number) => {
      cents += Math.round(v * 100);
    };
    return { storage, cents: () => cents };
  };
  const line = (accountNormal: string, debit: number, credit: number) =>
    new Ledger([
      {
        accountId: 1,
        currencyCode: 'USD',
        accountNormal,
        debit,
        credit,
      } as any,
    ]);

  it.each([
    ['bill line on an equity account', 'credit', 'debit', 450, 0, -45000],
    ['invoice line on an expense account', 'debit', 'credit', 0, 450, -45000],
    ['bill line on an expense account', 'debit', 'debit', 450, 0, 45000],
  ])('%s', async (_name, normal, posted, debit, credit, expected) => {
    const { storage, cents } = build(normal);
    await storage.saveAccountsBalance(line(posted, debit, credit));
    expect(cents()).toBe(expected);

    // Edit: revert the stored row (normal read from the account), then re-post.
    await storage.saveAccountsBalance(line(normal, debit, credit).reverse());
    expect(cents()).toBe(0);
    await storage.saveAccountsBalance(line(posted, debit, credit));
    expect(cents()).toBe(expected);
  });
});
