import { normalizeLedgerEntries } from '@/modules/ob/Fx/LedgerBalanceGuard';
import { homeCents, centsToNumber } from '@/modules/ob/Fx/fx-money';
import { aggregateLiability } from './SalesTax.utils';

/**
 * Evenbooks M8-FX R10: sales tax on a foreign invoice is a home-currency
 * liability = round(tax foreign x document rate). The rounding residual of
 * the invoice never lands on a tax line, and the liability report (which
 * reads home GL amounts) shows the converted tax. Filing stays in home.
 */
const RATE = '1.234567891';
const TAX_RATE_ID = 4;

/**
 * Invoice entries as the upstream accrual GL (InvoiceAccrualGL) builds them:
 * amount x rate (float). Taxed income lines carry taxRateId too; only the tax
 * payable line has indexGroup 30.
 */
const invoice = (
  incomeLines: number[],
  tax: number,
  rate: string,
  { cashStyle = false } = {},
) => {
  const r = Number(rate);
  const total = incomeLines.reduce((s, a) => s + a, 0) + tax;
  const common = {
    transactionType: 'SaleInvoice',
    transactionId: 1,
    currencyCode: 'EUR',
    exchangeRate: r,
    date: '2026-12-01',
  };
  return [
    { ...common, accountId: 1, debit: total * r, credit: 0, index: 1 },
    ...incomeLines.map((a, i) => ({
      ...common,
      accountId: 10 + i,
      debit: 0,
      credit: a * r,
      index: 2 + i,
      taxRateId: TAX_RATE_ID,
    })),
    {
      ...common,
      accountId: 2,
      taxRateId: TAX_RATE_ID,
      debit: 0,
      credit: tax * r,
      index: 9,
      // The cash-basis payment GL (PaymentReceivedCashGL) sets no indexGroup.
      ...(cashStyle ? {} : { indexGroup: 30 }),
    },
  ] as any[];
};

const taxLine = (entries: any[]) => entries.find((e) => e.accountId === 2);

describe('M8-FX R10 sales tax on a foreign invoice', () => {
  it('100 EUR + 8% tax @1.234567891: tax liability = round(8 x rate) exactly', () => {
    const entries = invoice([100], 8, RATE);
    normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
    expect(taxLine(entries).credit).toBe(centsToNumber(homeCents(8, RATE)));
    expect(taxLine(entries).credit).toBe(9.88);
    expect(entries[0].debit).toBe(centsToNumber(homeCents(108, RATE)));
    const net = entries.reduce(
      (s, e) => s + Math.round(e.debit * 100) - Math.round(e.credit * 100),
      0,
    );
    expect(net).toBe(0);
  });

  it('the rounding residual goes to an income line even when the tax line is larger', () => {
    // 3 x 1 EUR + 8 EUR tax at 1.005: lines round to 1.01 x 3 + 8.04 = 11.07,
    // A/R = round(11 x 1.005) = 11.06. The 0.01 must not come off the tax.
    const entries = invoice([1, 1, 1], 8, '1.005');
    normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
    expect(taxLine(entries).credit).toBe(8.04);
    expect(entries[0].debit).toBe(11.06);
    const incomes = entries
      .filter((e) => e.accountId >= 10)
      .map((e) => e.credit)
      .sort();
    expect(incomes).toEqual([1, 1.01, 1.01]);
  });

  it('6 taxed lines of 1.00 EUR + 20% tax @1.005: tax = round(1.20 x 1.005) = 1.21', () => {
    // Lines round to 1.01 x 6 + 1.21 = 7.27, A/R = round(7.20 x 1.005) = 7.24.
    // The 0.03 residual goes to an income line, never the tax line, even
    // though the income lines carry taxRateId too.
    const entries = invoice([1, 1, 1, 1, 1, 1], 1.2, '1.005');
    normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
    expect(taxLine(entries).credit).toBe(1.21);
    expect(taxLine(entries).credit).toBe(
      centsToNumber(homeCents(1.2, '1.005')),
    );
    expect(entries[0].debit).toBe(7.24);
    const net = entries.reduce(
      (s, e) => s + Math.round(e.debit * 100) - Math.round(e.credit * 100),
      0,
    );
    expect(net).toBe(0);
  });

  it('cash-style tax lines (no indexGroup) are found by the tax payable account', () => {
    const entries = invoice([1, 1, 1, 1, 1, 1], 1.2, '1.005', {
      cashStyle: true,
    });
    normalizeLedgerEntries(entries, {
      homeCurrency: 'USD',
      taxAccountIds: [2],
    });
    expect(taxLine(entries).credit).toBe(1.21);
    expect(entries[0].debit).toBe(7.24);
  });

  it('the liability report shows the converted (home) tax', () => {
    const entries = invoice([100], 8, RATE);
    normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
    const tax = taxLine(entries);
    const result = aggregateLiability({
      agencies: [{ id: 1, name: 'State' }],
      rates: { [TAX_RATE_ID]: { name: 'State 8%', rate: 8 } },
      rateAgency: { [TAX_RATE_ID]: 1 },
      components: {},
      glRows: [
        { taxRateId: TAX_RATE_ID, credit: tax.credit, debit: tax.debit },
      ],
      docs: [],
    });
    expect(result.agencies[0]).toMatchObject({ collected: 9.88, owed: 9.88 });
    expect(result.totals.collected).toBe(9.88);
  });
});
