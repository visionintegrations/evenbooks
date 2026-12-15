import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { isHomeRate } from './fx-money';

/** Upstream slug of the seeded Exchange Gain or Loss account (typo is upstream's). */
export const EXCHANGE_GAIN_LOSS_SLUG = 'exchange-grain-loss';
export const EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING =
  'EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING';

/** True when the payment or any document it settles is in a foreign currency (rate other than 1). */
export const isForeignPayment = (
  payment: { exchangeRate?: unknown; entries?: Array<Record<string, any>> },
  doc: 'invoice' | 'bill',
): boolean =>
  !isHomeRate(payment?.exchangeRate) ||
  (payment?.entries ?? []).some((e) => !isHomeRate(e?.[doc]?.exchangeRate));

/** Looks up the Exchange Gain or Loss account inside the caller's transaction. */
export const findGainLossAccount = (
  knex: Knex | Knex.Transaction,
): Promise<{ id: number } | undefined> =>
  knex('accounts').where('slug', EXCHANGE_GAIN_LOSS_SLUG).first('id');

/**
 * Evenbooks M8-FX: the Exchange Gain or Loss account id. A foreign payment
 * cannot be posted without it (EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING, before any
 * entry is built); a home-currency payment never posts to it.
 */
export const requireGainLossAccountId = (
  account: { id?: number } | null | undefined,
  foreign: boolean,
): number | undefined => {
  if (account?.id) return account.id;
  if (foreign) {
    throw new ServiceError(
      EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING,
      'The Exchange Gain or Loss account is missing. Restore it in the chart of accounts before recording a foreign-currency payment.',
    );
  }
  return undefined;
};
