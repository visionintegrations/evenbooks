import { RefundCreditNoteGLEntries } from '@/modules/CreditNoteRefunds/commands/RefundCreditNoteGLEntries';
import { RefundCreditNoteCashGL } from '@/modules/CreditNoteRefunds/commands/RefundCreditNoteCashGL';
import { normalizeLedgerEntries } from './LedgerBalanceGuard';
import { homeAmount } from './fx-money';

/**
 * Evenbooks M8-FX fx-3b: the refund half of a foreign refund receipt posts in
 * home currency: round(amount x rate) on A/R and the bank (accrual) and on the
 * bank with the income/tax lines scaled home/home (cash). A/R then nets to
 * 0.00 against the credit note, and both views balance.
 */
const AR = 99;
const BANK = 900;
const INCOME = 500;
const TAX = 4;

const creditNote = (rate: number, lines: number[], taxes: number[] = []) => {
  const subtotal = lines.reduce((s, l) => s + l, 0);
  const tax = taxes.reduce((s, t) => s + t, 0);
  const total = subtotal + tax;
  return {
    exchangeRate: rate,
    total,
    totalLocal: total * rate,
    discountAmountLocal: null,
    adjustmentLocal: null,
    customerId: 50,
    entries: lines.map((amount, i) => ({
      itemId: 10 + i,
      totalExcludingTax: amount,
      taxAmount: taxes[i] ?? 0,
      taxRateId: taxes[i] ? 3 : null,
      item: { sellAccountId: INCOME },
    })),
  };
};

const refundOf = (cn: ReturnType<typeof creditNote>) => ({
  id: 1,
  currencyCode: 'EUR',
  exchangeRate: cn.exchangeRate,
  amount: cn.total,
  date: '2032-05-01',
  referenceNo: 'R-1',
  description: 'Refund receipt',
  createdAt: new Date('2032-05-01'),
  branchId: 1,
  fromAccountId: BANK,
  creditNote: cn,
});

const accrualEntries = (refund: any) =>
  new RefundCreditNoteGLEntries(
    null as any,
    null as any,
    null as any,
    null as any,
    null as any,
  ).getRefundCreditGLEntries(refund, AR);

const cashEntries = (refund: any) =>
  new RefundCreditNoteCashGL(refund)
    .setDiscountAccountId(2)
    .setAdjustmentAccountId(3)
    .setTaxPayableAccountId(TAX)
    .getLedger()
    .getEntries();

const cents = (v: unknown) => Math.round((Number(v) || 0) * 100);
const net = (entries: any[], accountId?: number) =>
  entries
    .filter((e) => accountId === undefined || e.accountId === accountId)
    .reduce((s, e) => s + cents(e.debit) - cents(e.credit), 0);

describe('homeAmount', () => {
  it('is the amount at rate 1 and round(amount x rate) otherwise', () => {
    expect(homeAmount(108.005, 1)).toBe(108.005);
    expect(homeAmount(33.33, '1.123456789')).toBe(37.44);
    expect(homeAmount(100, 1.1)).toBe(110);
  });
});

describe('M8-FX fx-3b: foreign refund receipt GL', () => {
  it('accrual: A/R and bank carry round(amount x rate)', () => {
    const refund = refundOf(creditNote(1.1, [100]));
    const entries = accrualEntries(refund);
    const ar = entries.find((e) => e.accountId === AR)!;
    const bank = entries.find((e) => e.accountId === BANK)!;
    expect(ar.debit).toBe(110);
    expect(bank.credit).toBe(110);
  });

  it('cash: the bank and income lines are in home currency and balance', () => {
    const refund = refundOf(creditNote(1.1, [100]));
    const entries = cashEntries(refund);
    expect(entries.find((e) => e.accountId === BANK)!.credit).toBe(110);
    expect(entries.find((e) => e.accountId === INCOME)!.debit).toBeCloseTo(
      110,
      2,
    );
    expect(net(entries)).toBe(0);
  });

  it('awkward rate, two lines and tax: both views balance after the ledger guard', () => {
    const cn = creditNote(1.123456789, [33.33, 21.07], [2.67]);
    const refund = refundOf(cn);
    const all = [
      ...accrualEntries(refund).map((e) => ({ ...e })),
      ...cashEntries(refund).map((e) => ({ ...e })),
    ];
    normalizeLedgerEntries(all as any, {
      homeCurrency: 'USD',
      taxAccountIds: [TAX],
    });
    const accrual = all.filter((e) => e.basis === 'accrual');
    const cash = all.filter((e) => e.basis === 'cash');
    expect(net(accrual)).toBe(0);
    expect(net(cash)).toBe(0);
    // round(57.07 x 1.123456789) = 64.12 on A/R: the credit note's A/R credit.
    expect(cents(accrual.find((e) => e.accountId === AR)!.debit)).toBe(6412);
    expect(cents(cash.find((e) => e.accountId === BANK)!.credit)).toBe(6412);
    // Tax keeps round(2.67 x rate) = 3.00.
    expect(cents(cash.find((e) => e.accountId === TAX)!.debit)).toBe(300);
  });

  it('rate 1 posts the stored amount unchanged', () => {
    const refund = refundOf(creditNote(1, [100.5]));
    expect(accrualEntries(refund).find((e) => e.accountId === AR)!.debit).toBe(
      100.5,
    );
  });
});

describe('M8-FX fx-3b: refund A/R account', () => {
  const run = async (currencyCode: string | null) => {
    const asked: unknown[] = [];
    const refund = { ...refundOf(creditNote(1, [10])), currencyCode };
    const service = new RefundCreditNoteGLEntries(
      { commit: async () => undefined } as any,
      {
        findOrCreateAccountReceivable: async (ccy: unknown) => (
          asked.push(ccy), { id: AR }
        ),
        findOrCreateDiscountAccount: async () => ({ id: 2 }),
        findOrCreateOtherChargesAccount: async () => ({ id: 3 }),
        findOrCreateTaxPayable: async () => ({ id: TAX }),
      } as any,
      null as any,
      (() => ({
        query: () => ({
          findById: () => ({ withGraphFetched: async () => refund }),
        }),
      })) as any,
      { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
    );
    await service.createRefundCreditGLEntries(1);
    return asked;
  };

  it('a refund without a currency uses the home-currency A/R', async () => {
    expect(await run(null)).toEqual(['USD']);
  });

  it('a foreign refund uses its currency A/R', async () => {
    expect(await run('EUR')).toEqual(['EUR']);
  });
});
