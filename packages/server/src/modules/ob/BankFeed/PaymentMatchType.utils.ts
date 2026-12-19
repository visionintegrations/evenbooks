/**
 * Evenbooks C1: pure rules for matching recorded payments (bill payments, customer payments) to bank
 * lines. Money is compared in integer cents / milli-units, never as floats.
 */
import * as moment from 'moment';
import {
  centsToNumber,
  homeCents,
  toUnits,
  unitsToNumber,
} from '@/modules/ob/Fx/fx-money';
import { BankFeedError } from './BankFeed.errors';
import { moneyScale } from './matchTotals';
import { toMilli } from './money';

export const BILL_PAYMENT_MATCH_TYPE = 'BillPayment';
export const PAYMENT_RECEIVED_MATCH_TYPE = 'PaymentReceive';

/** The parts of a payment that decide what the bank shows. */
export interface PaymentBankFields {
  amount: number | string;
  currencyCode?: string | null;
  exchangeRate?: number | string | null;
  accountId: number;
  date: Date | string;
}

export const ymd = (d: Date | string): string => moment(d).format('YYYY-MM-DD');

/**
 * The payment's amount in its bank account's currency, or null when it has none (then the payment is
 * not offered). Same currency: the amount as entered. A foreign payment on a home-currency account:
 * the home amount the ledger posted (amount x the payment's rate, to the cent).
 */
export function paymentBankAmount(
  payment: Pick<PaymentBankFields, 'amount' | 'currencyCode' | 'exchangeRate'>,
  accountCurrency: string | null | undefined,
  homeCurrency: string | null | undefined,
): number | null {
  const account = accountCurrency || homeCurrency;
  const currency = payment.currencyCode || homeCurrency;
  if (currency === account) {
    const scale = moneyScale(currency);
    return unitsToNumber(toUnits(payment.amount, scale), scale);
  }
  if (account !== homeCurrency || !Number(payment.exchangeRate)) return null;
  return centsToNumber(homeCents(payment.amount, payment.exchangeRate));
}

/**
 * Why a payment cannot match the given feed lines, or null when it can: it must not be matched already,
 * and every line must be on the payment's own account, in the payment's direction.
 */
export function paymentMatchError(
  payment: { accountId: number; direction: 'in' | 'out' },
  alreadyMatched: boolean,
  lines: { accountId: number; amount: number | string }[],
): BankFeedError | null {
  if (alreadyMatched) return BankFeedError.BANK_FEED_MATCH_ALREADY_MATCHED;
  const sign = payment.direction === 'in' ? 1 : -1;
  const wrong = lines.some(
    (l) =>
      Number(l.accountId) !== Number(payment.accountId) ||
      toMilli(l.amount) * sign <= 0,
  );
  return wrong ? BankFeedError.BANK_FEED_MATCH_ACCOUNT_MISMATCH : null;
}

/** Whether an edit leaves everything a bank match relies on as it was. */
export function paymentBankFieldsUnchanged(
  before: PaymentBankFields,
  after: PaymentBankFields,
): boolean {
  return (
    toMilli(before.amount) === toMilli(after.amount) &&
    Number(before.accountId) === Number(after.accountId) &&
    (before.currencyCode || null) === (after.currencyCode || null) &&
    Number(before.exchangeRate || 1) === Number(after.exchangeRate || 1) &&
    ymd(before.date) === ymd(after.date)
  );
}
