import { PaymentReceivedCashGL } from '@/modules/PaymentReceived/commands/PaymentReceivedCashGL';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { BillPaymentCashGL } from '@/modules/BillPayments/commands/BillPaymentCashGL';
import { BillPayment } from '@/modules/BillPayments/models/BillPayment';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { toMilli } from '../Reports/money';
import { itemHomeMilli } from '../BankDeposits/BankDeposits.fx';
import { homeCents, homeCentsAllocation } from './fx-money';

/**
 * Evenbooks M8-FX R4: a cash-basis payment of a foreign document at another
 * rate balances in home currency as stored (each amount kept to 3 decimals,
 * like DECIMAL(13,3)), recognises income/expense at the document rate and
 * posts the rate difference to Exchange Gain or Loss.
 */
const GAIN_LOSS = 900;

const storedNet = (entries: ILedgerEntry[]) =>
  entries.reduce((s, e) => s + toMilli(e.debit) - toMilli(e.credit), 0n);
const sumOf = (
  entries: ILedgerEntry[],
  accountId: number,
  side: 'debit' | 'credit',
) =>
  entries
    .filter((e) => e.accountId === accountId)
    .reduce((s, e) => s + toMilli(e[side]), 0n);

// 3 lines of 33.33 EUR at 1.10 (home 109.99), paid 40 EUR at 1.12.
const invoice = {
  id: 10,
  exchangeRate: 1.1,
  total: 99.99,
  totalLocal: 99.99 * 1.1,
  discountAmountLocal: null,
  adjustmentLocal: null,
  entries: [1, 2, 3].map((i) => ({
    itemId: i,
    sellAccountId: 500,
    costAccountId: 500,
    totalExcludingTax: 33.33,
    taxAmount: 0,
  })),
};

describe('cash-basis FX settlement (R4)', () => {
  it('balances a foreign customer payment at a different rate and books the rate difference', () => {
    const payment = {
      id: 1,
      paymentDate: '2026-01-10',
      currencyCode: 'EUR',
      exchangeRate: 1.12,
      amount: 40,
      depositAccountId: 100,
      customerId: 5,
      entries: [{ invoiceId: 10, paymentAmount: 40, invoice }],
    } as unknown as PaymentReceived;
    const gl = new PaymentReceivedCashGL(payment)
      .setTaxPayableAccountId(200)
      .setDiscountAccountId(300)
      .setOtherChargesAccountId(400)
      .setExchangeGainOrLossAccountId(GAIN_LOSS);
    const entries = gl.GLEntries();

    expect(storedNet(entries)).toBe(0n);
    expect(sumOf(entries, 100, 'debit')).toBe(44800n);
    // Income at the invoice rate: 40 EUR x 1.10.
    expect(sumOf(entries, 500, 'credit')).toBe(44000n);
    expect(sumOf(entries, GAIN_LOSS, 'credit')).toBe(800n);
  });

  it('balances a foreign vendor payment at a different rate and books the rate difference', () => {
    const bill = { ...invoice, id: 20 };
    const payment = {
      id: 2,
      paymentDate: '2026-01-10',
      currencyCode: 'EUR',
      exchangeRate: 1.12,
      amount: 40,
      paymentAccountId: 100,
      vendorId: 6,
      entries: [{ billId: 20, paymentAmount: 40, bill }],
    } as unknown as BillPayment;
    const gl = new BillPaymentCashGL(payment)
      .setTaxPayableAccountId(200)
      .setPurchaseDiscountAccountId(300)
      .setOtherExpensesAccountId(400)
      .setExchangeGainOrLossAccountId(GAIN_LOSS);
    const entries = gl.GLEntries();

    expect(storedNet(entries)).toBe(0n);
    expect(sumOf(entries, 100, 'credit')).toBe(44800n);
    // Expense at the bill rate: 40 EUR x 1.10; paying more home is a loss.
    expect(sumOf(entries, 500, 'debit')).toBe(44000n);
    expect(sumOf(entries, GAIN_LOSS, 'debit')).toBe(800n);
  });
});

describe('cash-basis FX: bank rows of one payment sum to its accrual home amount', () => {
  // One EUR invoice of 1.00 at 1.005, paid by two entries of 0.50 EUR at 1.005.
  // Each entry alone is round(0.50 x 1.005) = 0.50, but the accrual posting
  // (and so the deposit) moves round(1.00 x 1.005) = 1.01.
  const doc = {
    id: 11,
    exchangeRate: 1.005,
    total: 1,
    totalLocal: 1.005,
    discountAmountLocal: null,
    adjustmentLocal: null,
    entries: [
      {
        itemId: 1,
        sellAccountId: 500,
        costAccountId: 500,
        totalExcludingTax: 1,
        taxAmount: 0,
      },
    ],
  };
  const depositHome = BigInt(
    itemHomeMilli(null, { amount: 1, exchangeRate: 1.005 }),
  );

  it('customer payment: Undeposited Funds gets exactly what the deposit takes out', () => {
    const payment = {
      id: 3,
      paymentDate: '2026-01-10',
      currencyCode: 'EUR',
      exchangeRate: 1.005,
      amount: 1,
      depositAccountId: 100,
      customerId: 5,
      entries: [
        { invoiceId: 11, paymentAmount: 0.5, invoice: doc },
        { invoiceId: 11, paymentAmount: 0.5, invoice: doc },
      ],
    } as unknown as PaymentReceived;
    const entries = new PaymentReceivedCashGL(payment)
      .setTaxPayableAccountId(200)
      .setDiscountAccountId(300)
      .setOtherChargesAccountId(400)
      .setExchangeGainOrLossAccountId(GAIN_LOSS)
      .GLEntries();

    expect(depositHome).toBe(1010n);
    expect(storedNet(entries)).toBe(0n);
    // Cash basis Undeposited Funds after the deposit: 0.00.
    expect(sumOf(entries, 100, 'debit') - depositHome).toBe(0n);
    // Every row is whole cents.
    for (const e of entries) {
      expect(toMilli(e.debit) % 10n).toBe(0n);
      expect(toMilli(e.credit) % 10n).toBe(0n);
    }
  });

  it('vendor payment: the bank rows sum to round(total x rate) too', () => {
    const payment = {
      id: 4,
      paymentDate: '2026-01-10',
      currencyCode: 'EUR',
      exchangeRate: 1.005,
      amount: 1,
      paymentAccountId: 100,
      vendorId: 6,
      entries: [
        { billId: 21, paymentAmount: 0.5, bill: { ...doc, id: 21 } },
        { billId: 21, paymentAmount: 0.5, bill: { ...doc, id: 21 } },
      ],
    } as unknown as BillPayment;
    const entries = new BillPaymentCashGL(payment)
      .setTaxPayableAccountId(200)
      .setPurchaseDiscountAccountId(300)
      .setOtherExpensesAccountId(400)
      .setExchangeGainOrLossAccountId(GAIN_LOSS)
      .GLEntries();

    expect(storedNet(entries)).toBe(0n);
    expect(sumOf(entries, 100, 'credit')).toBe(1010n);
  });
});

describe('homeCentsAllocation (largest remainder)', () => {
  it('splits round(sum x rate) over the parts, largest remainders first', () => {
    expect(homeCentsAllocation([0.5, 0.5], 1.005)).toEqual([51n, 50n]);
    expect(homeCentsAllocation([0.3, 0.7], 1.005)).toEqual([30n, 71n]);
    expect(homeCentsAllocation([40], 1.12)).toEqual([4480n]);
    expect(homeCentsAllocation([], 1.12)).toEqual([]);
    const parts = homeCentsAllocation([33.33, 33.33, 33.34], 1.123456789);
    expect(parts.reduce((s, c) => s + c, 0n)).toBe(homeCents(100, 1.123456789));
  });
});
