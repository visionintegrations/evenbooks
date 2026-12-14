import { AccountNormal } from '@/modules/Accounts/Accounts.types';
import { sumBy } from 'lodash';
import { RefundCreditNoteCashGL } from './RefundCreditNoteCashGL';

const buildCreditNote = (overrides: Record<string, any> = {}) => ({
  exchangeRate: 1,
  totalLocal: 1000,
  discountAmountLocal: null,
  adjustmentLocal: null,
  customerId: 50,
  entries: [
    {
      itemId: 10,
      totalExcludingTax: 1000,
      sellAccountId: null,
      description: 'Item description',
      item: { sellAccountId: 500 },
    },
  ],
  ...overrides,
});

const buildRefund = (overrides: Record<string, any> = {}) => ({
  id: 1,
  currencyCode: 'USD',
  exchangeRate: 1,
  amount: 1000,
  date: '2023-01-01',
  referenceNo: 'REF-1',
  description: 'Refund description',
  createdAt: new Date('2023-01-01'),
  branchId: 1,
  fromAccountId: 900,
  creditNote: buildCreditNote(),
  ...overrides,
});

const buildLedger = (refund: any) =>
  new RefundCreditNoteCashGL(refund)
    .setDiscountAccountId(2)
    .setAdjustmentAccountId(3)
    .getLedger();

describe('RefundCreditNoteCashGL', () => {
  it('credits the withdrawal account and debits the income accounts', () => {
    const refund = buildRefund();
    const entries = buildLedger(refund).getEntries();

    const withdrawalEntry = entries.find((entry) => entry.accountId === 900);
    const incomeEntry = entries.find((entry) => entry.accountId === 500);

    expect(withdrawalEntry.credit).toBe(1000);
    expect(withdrawalEntry.accountNormal).toBe(AccountNormal.DEBIT);
    expect(withdrawalEntry.basis).toBe('cash');
    expect(withdrawalEntry.indexGroup).toBe(50);

    expect(incomeEntry.debit).toBe(1000);
    expect(incomeEntry.accountNormal).toBe(AccountNormal.CREDIT);
    expect(incomeEntry.itemId).toBe(10);

    expect(sumBy(entries, 'debit')).toBeCloseTo(sumBy(entries, 'credit'), 2);
  });

  it('scales the entries by the refunded proportion for partial refunds', () => {
    const refund = buildRefund({
      amount: 900,
      creditNote: buildCreditNote({
        totalLocal: 1800,
        discountAmountLocal: 200,
        entries: [
          {
            itemId: 10,
            totalExcludingTax: 2000,
            sellAccountId: null,
            description: 'Item description',
            item: { sellAccountId: 500 },
          },
        ],
      }),
    });
    const entries = buildLedger(refund).getEntries();

    const withdrawalEntry = entries.find((entry) => entry.accountId === 900);
    const incomeEntry = entries.find((entry) => entry.accountId === 500);
    const discountEntry = entries.find((entry) => entry.accountId === 2);

    expect(withdrawalEntry.credit).toBe(900);
    expect(incomeEntry.debit).toBe(1000);
    expect(discountEntry.credit).toBe(100);
    expect(sumBy(entries, 'debit')).toBeCloseTo(sumBy(entries, 'credit'), 2);
  });

  it('mirrors the credit note adjustment sign', () => {
    const refund = buildRefund({
      amount: 850,
      creditNote: buildCreditNote({
        totalLocal: 850,
        adjustmentLocal: 50,
        entries: [
          {
            itemId: 10,
            totalExcludingTax: 800,
            sellAccountId: null,
            description: 'Item description',
            item: { sellAccountId: 500 },
          },
        ],
      }),
    });
    const entries = buildLedger(refund).getEntries();

    const adjustmentEntry = entries.find((entry) => entry.accountId === 3);

    expect(adjustmentEntry.debit).toBe(50);
    expect(sumBy(entries, 'debit')).toBeCloseTo(sumBy(entries, 'credit'), 2);
  });

  it('mirrors multiple items and prefers the entry-level income account', () => {
    const refund = buildRefund({
      creditNote: buildCreditNote({
        entries: [
          {
            itemId: 10,
            totalExcludingTax: 600,
            sellAccountId: 501,
            description: 'Item one',
            item: { sellAccountId: 500 },
          },
          {
            itemId: 11,
            totalExcludingTax: 400,
            sellAccountId: null,
            description: 'Item two',
            item: { sellAccountId: 502 },
          },
        ],
      }),
    });
    const entries = buildLedger(refund).getEntries();

    expect(entries.find((entry) => entry.itemId === 10).accountId).toBe(501);
    expect(entries.find((entry) => entry.itemId === 11).accountId).toBe(502);
    expect(sumBy(entries, 'debit')).toBeCloseTo(sumBy(entries, 'credit'), 2);
  });

  it('returns no entries when the refunded proportion cannot be computed', () => {
    const refund = buildRefund({
      creditNote: buildCreditNote({ totalLocal: 0 }),
    });
    const entries = buildLedger(refund).getEntries();

    expect(entries).toHaveLength(0);
  });

  describe('P4a: sales tax on the credit note', () => {
    const taxed = (amount: number) =>
      buildRefund({
        amount,
        creditNote: buildCreditNote({
          totalLocal: 108,
          entries: [
            {
              itemId: 10,
              totalExcludingTax: 100,
              taxAmount: 8,
              taxRateId: 7,
              isInclusiveTax: false,
              sellAccountId: 500,
              description: 'Taxed item',
              trackingCategories: [{ categoryId: 1, optionId: 11 }],
            },
          ],
        }),
      });
    const ledger = (refund: any) =>
      new RefundCreditNoteCashGL(refund)
        .setDiscountAccountId(2)
        .setAdjustmentAccountId(3)
        .setTaxPayableAccountId(4)
        .getLedger()
        .getEntries();

    it('a full refund debits the whole tax, balanced', () => {
      const entries = ledger(taxed(108));
      const tax = entries.find((entry) => entry.accountId === 4);

      expect(tax.debit).toBeCloseTo(8, 3);
      expect(tax.taxRateId).toBe(7);
      expect(tax.basis).toBe('cash');
      expect(sumBy(entries, 'debit')).toBeCloseTo(sumBy(entries, 'credit'), 3);
    });

    it('a partial refund debits the tax share by the refund ratio, balanced', () => {
      const entries = ledger(taxed(54));

      expect(entries.find((entry) => entry.accountId === 4).debit).toBeCloseTo(
        4,
        3,
      );
      expect(
        entries.find((entry) => entry.accountId === 500).debit,
      ).toBeCloseTo(50, 3);
      expect(sumBy(entries, 'debit')).toBeCloseTo(sumBy(entries, 'credit'), 3);
    });

    it('a partial refund of several odd-cent taxed lines stores whole cents and balances exactly', () => {
      // Three lines of 33.33 at 8.875% exclusive: tax 2.96 each, total 108.87. Refunding 50.00
      // scales every row by 50 / 108.87; unrounded rows stored at 3 decimals end a few mills off.
      const line = (itemId: number) => ({
        itemId,
        totalExcludingTax: 33.33,
        taxAmount: 33.33 * 0.08875,
        taxRateId: 7,
        isInclusiveTax: false,
        sellAccountId: 500,
        description: 'Odd-cent line',
      });
      const refund = buildRefund({
        amount: 50,
        creditNote: buildCreditNote({
          totalLocal: 108.87,
          entries: [line(10), line(11), line(12)],
        }),
      });
      const entries = ledger(refund);
      const mills = (value: number) => Math.round((Number(value) || 0) * 1000);

      for (const entry of entries) {
        expect(mills(entry.debit) % 10).toBe(0);
        expect(mills(entry.credit) % 10).toBe(0);
      }
      const debit = entries.reduce((sum, e) => sum + mills(e.debit), 0);
      const credit = entries.reduce((sum, e) => sum + mills(e.credit), 0);
      expect(credit).toBe(50000);
      expect(debit).toBe(credit);
    });

    it('a partial refund with a discount and adjustment balances exactly in cents', () => {
      const refund = buildRefund({
        amount: 33.33,
        creditNote: buildCreditNote({
          totalLocal: 100,
          discountAmountLocal: 3.33,
          adjustmentLocal: 1.11,
          entries: [
            {
              itemId: 10,
              totalExcludingTax: 33.33,
              taxAmount: 2.22,
              taxRateId: 7,
              isInclusiveTax: false,
              sellAccountId: 500,
            },
            {
              itemId: 11,
              totalExcludingTax: 66.67,
              taxAmount: 0,
              sellAccountId: 501,
            },
          ],
        }),
      });
      const entries = ledger(refund);
      const mills = (value: number) => Math.round((Number(value) || 0) * 1000);

      for (const entry of entries) {
        expect(mills(entry.debit) % 10).toBe(0);
        expect(mills(entry.credit) % 10).toBe(0);
      }
      expect(entries.reduce((sum, e) => sum + mills(e.debit), 0)).toBe(
        entries.reduce((sum, e) => sum + mills(e.credit), 0),
      );
    });

    it('puts the rounding remainder on the last non-zero row, never on a zero-amount line', () => {
      const refund = buildRefund({
        // 10.00 of 30.03: each 10.01 line scales to 3.333, stored 3.33; one cent is left over.
        amount: 10,
        creditNote: buildCreditNote({
          totalLocal: 30.03,
          entries: [
            { itemId: 10, totalExcludingTax: 10.01, sellAccountId: 500 },
            { itemId: 11, totalExcludingTax: 10.01, sellAccountId: 501 },
            { itemId: 12, totalExcludingTax: 10.01, sellAccountId: 503 },
            { itemId: 13, totalExcludingTax: 0, sellAccountId: 502 },
          ],
        }),
      });
      const entries = ledger(refund);
      const mills = (value: number) => Math.round((Number(value) || 0) * 1000);
      const zeroLine = entries.find((entry) => entry.accountId === 502);

      expect(mills(zeroLine.debit)).toBe(0);
      expect(entries.find((entry) => entry.accountId === 503).debit).toBe(3.34);
      expect(mills(zeroLine.credit)).toBe(0);
      expect(entries.reduce((sum, e) => sum + mills(e.debit), 0)).toBe(
        entries.reduce((sum, e) => sum + mills(e.credit), 0),
      );
    });

    it('untaxed lines add no tax row', () => {
      const entries = ledger(buildRefund());
      expect(entries.filter((entry) => entry.accountId === 4)).toHaveLength(0);
    });
  });
});
