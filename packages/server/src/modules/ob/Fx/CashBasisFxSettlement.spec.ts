import { PaymentReceivedCashGL } from '@/modules/PaymentReceived/commands/PaymentReceivedCashGL';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { BillPaymentCashGL } from '@/modules/BillPayments/commands/BillPaymentCashGL';
import { BillPayment } from '@/modules/BillPayments/models/BillPayment';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { toMilli } from '../Reports/money';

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
