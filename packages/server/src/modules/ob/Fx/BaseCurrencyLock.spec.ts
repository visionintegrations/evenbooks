import { getPreventMutateBaseCurrencyModels } from '@/common/decorators/LockMutateBaseCurrency.decorator';
import { OrganizationBaseCurrencyLocking } from '@/modules/Organization/Organization/OrganizationBaseCurrencyLocking.service';
import { registerBaseCurrencyLocks } from './Fx.module';
import { ObMultiCurrencyFlag } from './models/ObMultiCurrencyFlag.model';

/** Answers every lock query with a row only for the named models. */
const moduleRefWith = (lockedNames: string[]) => ({
  get: (name: string) => () => ({
    name,
    modifiers: {},
    query: () => {
      const b: any = {
        modify: () => b,
        select: () => b,
        first: () => b,
        then: (resolve: any) =>
          resolve(lockedNames.includes(name) ? { id: 1 } : undefined),
      };
      return b;
    },
  }),
});

describe('Home-currency lock (R6)', () => {
  beforeAll(() => registerBaseCurrencyLocks());

  it('registers the ledger and the multi-currency switch as locks', () => {
    const names = [...getPreventMutateBaseCurrencyModels().keys()];
    expect(names).toEqual(
      expect.arrayContaining(['AccountTransaction', 'ObMultiCurrencyFlag']),
    );
  });

  it('locks the home currency once any ledger entry exists (every posting document writes one)', async () => {
    const lock = new OrganizationBaseCurrencyLocking(
      moduleRefWith(['AccountTransaction']) as any,
    );
    await expect(lock.isBaseCurrencyMutateLocked()).resolves.toBe(true);
  });

  it('locks the home currency once multi-currency is on', async () => {
    const lock = new OrganizationBaseCurrencyLocking(
      moduleRefWith(['ObMultiCurrencyFlag']) as any,
    );
    await expect(lock.isBaseCurrencyMutateLocked()).resolves.toBe(true);
  });

  it('a fresh company (no entries, switch off) can still change it', async () => {
    const lock = new OrganizationBaseCurrencyLocking(moduleRefWith([]) as any);
    await expect(lock.isBaseCurrencyMutateLocked()).resolves.toBe(false);
  });

  it('the switch lock reads the ob_fx multi_currency_enabled row', () => {
    const calls: unknown[][] = [];
    const q: any = new Proxy(
      {},
      {
        get:
          (_t, prop) =>
          (...args: unknown[]) => (calls.push([prop, ...args]), q),
      },
    );
    (ObMultiCurrencyFlag.modifiers as any).preventMutateBaseCurrency(q);
    expect(calls).toEqual(
      expect.arrayContaining([
        ['where', 'group', 'ob_fx'],
        ['where', 'key', 'multi_currency_enabled'],
      ]),
    );
  });
});
