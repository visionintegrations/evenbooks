import { Ledger } from './Ledger';
import { LedgerContactsBalanceStorage } from './LedgerContactStorage.service';
import { LedegrAccountsStorage } from './LedgetAccountStorage.service';

/**
 * Evenbooks: the ledger stores 3 decimals, so the cached balances must move by
 * the stored amounts. Home-currency lines arrive unrounded (quantity x rate);
 * caching them as they are left a sub-cent residue after a void.
 */
const build = (currencyCode = 'USD') => {
  const changes: { account: number[]; contact: number[] } = {
    account: [],
    contact: [],
  };
  const tenancy = {
    getTenant: async () => ({ metadata: { baseCurrency: 'USD' } }),
  } as any;
  const account = { id: 1, currencyCode, accountNormal: 'debit' };
  const accounts = new LedegrAccountsStorage(
    tenancy,
    { getDependencyGraph: async () => ({ dependantsOf: () => [] }) } as any,
    (() => ({ query: () => ({ findById: async () => account }) })) as any,
  );
  const contacts = new LedgerContactsBalanceStorage(
    tenancy,
    (() => ({
      query: () => ({ findById: async () => ({ id: 5, currencyCode }) }),
    })) as any,
    (() => ({ query: () => ({ whereIn: async () => [account] }) })) as any,
  );
  (accounts as any).saveAccountBalance = async (_: number, v: number) =>
    changes.account.push(v);
  (contacts as any).changeContactBalance = async (_: number, v: number) =>
    changes.contact.push(v);
  const save = async (lines: any[]) => {
    const ledger = new Ledger(
      lines.map((l) => ({
        accountId: 1,
        contactId: 5,
        currencyCode,
        accountNormal: 'debit',
        credit: 0,
        debit: 0,
        ...l,
      })),
    );
    await accounts.saveAccountsBalance(ledger);
    await contacts.saveContactsBalance(ledger);
  };
  return { changes, save };
};

describe('cached balances move by the amounts the ledger stores', () => {
  it('rounds each home-currency line to 3 decimals, half away from zero', async () => {
    const { changes, save } = build();
    await save([{ debit: 10.12345 }, { debit: 1.0005 }, { credit: 0.0004 }]);
    expect(changes).toEqual({ account: [11.124], contact: [11.124] });
  });

  it('adds without float noise', async () => {
    const { changes, save } = build();
    await save([{ debit: 0.1 }, { debit: 0.2 }]);
    expect(changes).toEqual({ account: [0.3], contact: [0.3] });
  });

  it('a revert of the stored rows cancels the post', async () => {
    const { changes, save } = build();
    await save([{ debit: 33.33333 }]);
    await save([{ credit: '33.333' }]); // read back from the ledger
    expect(changes).toEqual({
      account: [33.333, -33.333],
      contact: [33.333, -33.333],
    });
  });

  it('a foreign balance keeps its own currency, 5 and 3 decimals', async () => {
    const { changes, save } = build('EUR');
    await save([
      { debit: 45.66, exchangeRate: 1.37 },
      { debit: 5, currencyCode: 'USD', exchangeRate: 1 }, // not EUR: left out
    ]);
    expect(changes).toEqual({ account: [33.32847], contact: [33.328] });
  });
});
