import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { ItemEntriesTaxTransactions } from './ItemEntriesTaxTransactions.service';

const service = (salesTax = true) =>
  new ItemEntriesTaxTransactions(
    (() => ItemEntry) as any,
    (() => ({
      query: () => ({ whereIn: async () => [{ id: 7, rate: 10 }] }),
    })) as any,
    { accessible: async () => salesTax } as any,
  );

const withheld = (entries: object[], oldEntries?: any[], model = {}) =>
  service().assocTaxAmountWithheldFromEntries({ ...model, entries }, oldEntries)
    .taxAmountWithheld;

const line = (rate: number, extra = {}) => ({ quantity: 1, rate, ...extra });

describe('ItemEntriesTaxTransactions', () => {
  describe('assocTaxAmountWithheldFromEntries', () => {
    it('sums the taxed lines next to an untaxed one', () => {
      expect(withheld([line(1000, { taxRate: 10 }), line(200)])).toBe(100);
      expect(withheld([line(200), line(1000, { taxRate: 10 })])).toBe(100);
    });

    it('takes the tax out of an inclusive line next to an untaxed one', () => {
      const inclusive = { isInclusiveTax: true };

      expect(
        withheld([
          line(110, { taxRate: 10, ...inclusive }),
          line(50, inclusive),
        ]),
      ).toBe(10);
    });

    it('sets 0 over the old tax when no line is taxed', () => {
      expect(withheld([line(1000)], [], { taxAmountWithheld: 100 })).toBe(0);
      expect(withheld([line(1000, { taxRate: null })])).toBe(0);
    });

    it('sets 0 when the taxes cancel out', () => {
      const taxed = { taxRate: 10 };

      expect(withheld([line(100, taxed), line(-100, taxed)])).toBe(0);
    });

    it('uses the saved rate of a kept line sent without one', () => {
      const saved = [{ id: 1, taxRate: 10 }];

      expect(withheld([line(2000, { id: 1 })], saved)).toBe(200);
      expect(withheld([line(2000, { id: 1, taxRate: null })], saved)).toBe(0);
      expect(withheld([line(2000)], saved)).toBe(0);
    });
  });

  describe('assocTaxRateFromTaxIdToEntries', () => {
    it('clears the percentage only when the tax rate is cleared', async () => {
      const entries = await service().assocTaxRateFromTaxIdToEntries([
        { taxRateId: 7 },
        { taxRateId: null },
        {},
      ] as any);

      expect(entries.map((e) => e.taxRate)).toEqual([10, null, undefined]);
    });

    it('clears the percentage when the sales tax feature is off', async () => {
      const entries = await service(false).assocTaxRateFromTaxIdToEntries([
        { taxRateId: null },
      ] as any);

      expect(entries[0].taxRate).toBeNull();
    });
  });
});
