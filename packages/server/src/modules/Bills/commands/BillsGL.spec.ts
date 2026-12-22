import { sumBy } from 'lodash';
import { AccountNormal } from '@/modules/Accounts/Accounts.types';
import { BillGL } from './BillsGL';

const buildBill = (overrides: Record<string, any> = {}) =>
  ({
    id: 1,
    exchangeRate: 1,
    currencyCode: 'USD',
    userId: 1,
    referenceNo: 'REF-1',
    billNumber: 'B-100',
    billDate: '2023-01-01',
    branchId: 1,
    projectId: null,
    createdAt: new Date('2023-01-01'),
    discountType: 'amount',
    discount: 0,
    adjustment: 0,
    entries: [
      {
        id: 1,
        itemId: 10,
        totalExcludingTax: 1000,
        costAccountId: null,
        item: { type: 'inventory', inventoryAccountId: 100 },
      },
      {
        id: 2,
        itemId: 11,
        totalExcludingTax: 500,
        costAccountId: 200,
        item: { type: 'service' },
      },
    ],
    ...overrides,
  }) as any;

const buildLedger = (bill: any) =>
  new BillGL(bill)
    .setPayableAccountId(1)
    .setTaxPayableAccountId(2)
    .setPurchaseDiscountAccountId(3)
    .setOtherExpensesAccountId(4)
    .getBillLedger();

describe('BillGL', () => {
  it('posts only the lines of the bill, not the landed costs allocated to them', () => {
    const bill = buildBill({ totalLocal: 1500 });
    bill.entries[0].allocatedCostAmount = 100;
    const entries = buildLedger(bill).getEntries();
    const itemEntryOne = entries.find((entry) => entry.itemId === 10);
    const itemEntryTwo = entries.find((entry) => entry.itemId === 11);

    expect(itemEntryOne.debit).toBe(1000);
    expect(itemEntryOne.accountId).toBe(100);
    expect(itemEntryOne.indexGroup).toBe(10);
    expect(itemEntryOne.accountNormal).toBe(AccountNormal.DEBIT);

    expect(itemEntryTwo.debit).toBe(500);
    expect(itemEntryTwo.accountId).toBe(200);
  });

  it('debits the selected cost account for a line without an item', () => {
    const ledger = buildLedger(
      buildBill({
        entries: [
          {
            id: 3,
            itemId: null,
            totalExcludingTax: 400,
            costAccountId: 250,
            item: undefined,
          },
        ],
      }),
    );

    const entries = ledger.getEntries();
    const itemEntry = entries.find((entry) => entry.itemId === null);

    expect(itemEntry.debit).toBe(400);
    expect(itemEntry.accountId).toBe(250);
  });

  it('applies the exchange rate to the item entries', () => {
    const ledger = buildLedger(buildBill({ exchangeRate: 2 }));

    const entries = ledger.getEntries();
    const itemEntryOne = entries.find((entry) => entry.itemId === 10);

    expect(itemEntryOne.debit).toBe(2000);
  });

  it('credits the tax of a negative line and debits the tax of the others', () => {
    const line = (
      id: number,
      totalExcludingTax: number,
      taxAmount: number,
    ) => ({
      id,
      totalExcludingTax,
      taxAmount,
      taxRateId: taxAmount ? 5 : null,
      costAccountId: 200,
    });
    // (1000 + 100) - (200 + 20) + 50 = 930 USD at a rate of 2.
    const entries = buildLedger(
      buildBill({
        exchangeRate: 2,
        totalLocal: 1860,
        entries: [line(1, 1000, 100), line(2, -200, -20), line(3, 50, 0)],
      }),
    ).getEntries();
    const taxes = entries.filter((entry) => entry.accountId === 2);

    expect(taxes.map(({ debit, credit }) => [debit, credit])).toEqual([
      [200, 0],
      [0, 40],
    ]);
    expect(taxes.map((entry) => entry.taxRateId)).toEqual([5, 5]);
    expect(sumBy(entries, 'debit')).toBeCloseTo(sumBy(entries, 'credit'), 2);
  });
});
