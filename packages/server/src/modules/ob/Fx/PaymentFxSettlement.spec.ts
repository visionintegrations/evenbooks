import { PaymentReceivedAccrualGL } from '@/modules/PaymentReceived/commands/PaymentReceivedAccrualGL';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { BillPaymentAccrualGL } from '@/modules/BillPayments/commands/BillPaymentAccrualGL';
import { BillPayment } from '@/modules/BillPayments/models/BillPayment';
import { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { normalizeLedgerEntries } from './LedgerBalanceGuard';
import { homeCents, toCents } from './fx-money';
import { fxPaymentGainLossCents } from './fx-settlement';

/**
 * Evenbooks M8-FX R3: a fully settled foreign document leaves zero home on
 * its A/R or A/P; the final payment takes the remaining home balance.
 */
const AR = 10;
const GAIN_LOSS = 900;

const doc = (total: number, rate: number) => ({
  id: 1,
  total,
  exchangeRate: rate,
});

const receive = (
  id: number,
  amount: number,
  rate: number,
  invoice: ReturnType<typeof doc>,
  otherPaid: number[],
): ILedgerEntry[] => {
  const payment = {
    id,
    amount,
    localAmount: amount * rate,
    exchangeRate: rate,
    currencyCode: 'EUR',
    paymentDate: '2026-01-10',
    depositAccountId: 100,
    customerId: 5,
    entries: [
      {
        invoiceId: 1,
        paymentAmount: amount,
        invoice,
        obOtherPaidAmounts: otherPaid,
      },
    ],
  } as unknown as PaymentReceived;
  const entries = new PaymentReceivedAccrualGL(payment)
    .setARAccountId(AR)
    .setExchangeGainOrLossAccountId(GAIN_LOSS)
    .setBaseCurrencyCode('USD')
    .GLEntries();
  normalizeLedgerEntries(entries);
  return entries;
};

const pay = (
  id: number,
  amount: number,
  rate: number,
  bill: ReturnType<typeof doc>,
  otherPaid: number[],
): ILedgerEntry[] => {
  const payment = {
    id,
    amount,
    localAmount: amount * rate,
    exchangeRate: rate,
    currencyCode: 'EUR',
    paymentDate: '2026-01-10',
    paymentAccountId: 100,
    vendorId: 6,
    entries: [
      { billId: 1, paymentAmount: amount, bill, obOtherPaidAmounts: otherPaid },
    ],
  } as unknown as BillPayment;
  const entries = new BillPaymentAccrualGL(payment)
    .setAPAccountId(AR)
    .setGainLossAccountId(GAIN_LOSS)
    .setBaseCurrency('USD')
    .getBillPaymentLedger()
    .getEntries();
  normalizeLedgerEntries(entries);
  return entries;
};

const balance = (entries: ILedgerEntry[], accountId: number) =>
  entries
    .filter((e) => e.accountId === accountId)
    .reduce((s, e) => s + toCents(e.debit) - toCents(e.credit), 0n);

describe('PaymentFxSettlement (R3)', () => {
  it('invoice 100 EUR @1.10, paid 40 @1.12 + 60 @1.07: A/R home 0.00, gain/loss -1.00', () => {
    const invoice = doc(100, 1.1);
    const invoiceAR = homeCents(100, 1.1);
    const p1 = receive(1, 40, 1.12, invoice, []);
    const p2 = receive(2, 60, 1.07, invoice, [40]);
    expect(invoiceAR + balance([...p1, ...p2], AR)).toBe(0n);
    // Gain/loss account: credit = gain. 40 x 0.02 + 60 x (-0.03) = -1.00.
    expect(-balance([...p1, ...p2], GAIN_LOSS)).toBe(-100n);
  });

  it('bill 100 EUR @1.10, paid 40 @1.12 + 60 @1.07: A/P home 0.00, gain/loss +1.00', () => {
    const bill = doc(100, 1.1);
    const billAP = -homeCents(100, 1.1);
    const p1 = pay(1, 40, 1.12, bill, []);
    const p2 = pay(2, 60, 1.07, bill, [40]);
    expect(billAP + balance([...p1, ...p2], AR)).toBe(0n);
    // Paying 40 x 0.02 more and 60 x 0.03 less home: net gain 1.00 (credit).
    expect(-balance([...p1, ...p2], GAIN_LOSS)).toBe(100n);
  });

  it('final payment takes the rounding residual: 1.00 EUR @1.0051 paid 0.50 + 0.50', () => {
    const invoice = doc(1, 1.0051);
    const p1 = receive(1, 0.5, 1.0051, invoice, []);
    const p2 = receive(2, 0.5, 1.0051, invoice, [0.5]);
    expect(homeCents(1, 1.0051) + balance([...p1, ...p2], AR)).toBe(0n);
  });

  it('home-currency payments post no gain/loss', () => {
    expect(
      fxPaymentGainLossCents(50, 1, [
        { paymentAmount: 50, docTotal: 50, docRate: 1, otherPaidAmounts: [] },
      ]),
    ).toBe(0n);
  });

  it('an unapplied part of the payment is not a gain or loss', () => {
    // 50 EUR received at 1.12, 40 applied to an invoice at 1.10: gain = 40 x 0.02.
    expect(
      fxPaymentGainLossCents(50, 1.12, [
        {
          paymentAmount: 40,
          docTotal: 100,
          docRate: 1.1,
          otherPaidAmounts: [],
        },
      ]),
    ).toBe(80n);
  });
});
