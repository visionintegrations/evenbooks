/**
 * Evenbooks M8-FX R9: transfers between a foreign and a home account (or two
 * accounts in the same foreign currency). `amount` is in the foreign
 * currency; both sides post the same home amount, round(amount x rate),
 * so the entry balances in home. The rate is the one given, or derived from
 * the home amount the user entered (9 dp), or resolved for the date (R5).
 * Two different foreign currencies are refused (post-1.0).
 */
import { fxError } from '@/modules/ob/Fx/fx.errors';
import {
  centsToNumber,
  deriveRate,
  homeCents,
  normalizeRateInput,
} from '@/modules/ob/Fx/fx-money';
import type { TransferAccount, TransferKind } from './Transfers.utils';

const isForeign = (a: TransferAccount, base?: string | null) =>
  !!a.currencyCode && !!base && a.currencyCode !== base;

/** The foreign currency of the transfer, or null when both sides are home. */
export const transferForeignCurrency = (
  from: TransferAccount,
  to: TransferAccount,
  baseCurrency?: string | null,
): string | null => {
  const f = isForeign(from, baseCurrency) ? from.currencyCode! : null;
  const t = isForeign(to, baseCurrency) ? to.currencyCode! : null;
  if (f && t && f !== t) {
    throw fxError(
      'FOREIGN_CURRENCY_NOT_SUPPORTED',
      `Transfers between two different foreign currencies (${f} and ${t}) are not supported yet.`,
      { currencyCode: t, fromCurrencyCode: f },
    );
  }
  return f || t;
};

const blank = (v: unknown) => v === undefined || v === null || v === '';

const invalidRate = (message: string) =>
  fxError('INVALID_EXCHANGE_RATE', message);

/**
 * The rate from the request: the given rate (validated), or derived from the
 * entered home amount. Both given: they must agree to the cent. Neither:
 * null (the caller resolves the stored rate).
 */
export const transferRate = (input: {
  amount: unknown;
  exchangeRate?: unknown;
  homeAmount?: unknown;
}): string | null => {
  const hasRate = !blank(input.exchangeRate);
  const hasHome = !blank(input.homeAmount);
  let rate: string | null = null;
  if (hasRate) {
    rate = normalizeRateInput(input.exchangeRate);
    if (!rate) {
      throw invalidRate(
        'The exchange rate must be greater than 0 with at most 9 decimals.',
      );
    }
  }
  if (!hasHome) return rate;
  const derived = deriveRate(input.amount, input.homeAmount);
  if (!derived) {
    throw invalidRate(
      'No exchange rate with at most 9 decimals turns this amount into the home amount entered.',
    );
  }
  if (
    rate &&
    homeCents(input.amount, rate) !== homeCents(input.amount, derived)
  ) {
    throw invalidRate(
      'The exchange rate and the home amount do not agree. Enter one of them.',
    );
  }
  return rate ?? derived;
};

export interface TransferPlan {
  transactionType: 'transfer_to_account' | 'transfer_from_account';
  /** The account the cashflow transaction belongs to (its currency is the transaction's). */
  cashflowAccountId: number;
  creditAccountId: number;
  amount: number;
  currencyCode: string | null;
  exchangeRate: number;
  /** Home amount both sides move by. */
  homeAmount: number;
}

/**
 * Maps the transfer onto the upstream cashflow transaction. The cashflow
 * account carries the transaction currency, so it must be the foreign side:
 * from foreign: money out of `from` (transfer_to_account, as before);
 * from home to foreign: money into `to` (transfer_from_account, Dr to / Cr from).
 */
export const planTransferPosting = (input: {
  from: TransferAccount;
  to: TransferAccount;
  amount: number | string;
  currencyCode: string | null;
  rate: string | null;
  kind?: TransferKind;
}): TransferPlan => {
  const { from, to, currencyCode } = input;
  const amount = Number(input.amount);
  if (!currencyCode || !input.rate) {
    return {
      transactionType: 'transfer_to_account',
      cashflowAccountId: from.id,
      creditAccountId: to.id,
      amount,
      currencyCode: null,
      exchangeRate: 1,
      homeAmount: amount,
    };
  }
  const intoForeign = from.currencyCode !== currencyCode;
  return {
    transactionType: intoForeign
      ? 'transfer_from_account'
      : 'transfer_to_account',
    cashflowAccountId: intoForeign ? to.id : from.id,
    creditAccountId: intoForeign ? from.id : to.id,
    amount,
    currencyCode,
    exchangeRate: Number(input.rate),
    homeAmount: centsToNumber(homeCents(input.amount, input.rate)),
  };
};
