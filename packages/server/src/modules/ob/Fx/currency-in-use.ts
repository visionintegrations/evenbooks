import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

export const CURRENCY_IN_USE = 'CURRENCY_IN_USE';

interface UsageModel {
  query: () => any;
}

/**
 * Evenbooks M8-FX: a currency carried by any customer, vendor (contacts) or
 * account cannot be deleted. Throws CURRENCY_IN_USE (400) naming what uses it.
 */
export const assertCurrencyNotInUse = async (
  contactModel: () => UsageModel,
  accountModel: () => UsageModel,
  currencyCode: string,
): Promise<void> => {
  const [contact, account] = await Promise.all([
    contactModel()
      .query()
      .where('currencyCode', currencyCode)
      .select('id')
      .first(),
    accountModel()
      .query()
      .where('currencyCode', currencyCode)
      .select('id')
      .first(),
  ]);
  const usedBy = [
    ...(contact ? ['customers or vendors'] : []),
    ...(account ? ['accounts'] : []),
  ];
  if (usedBy.length === 0) return;

  throw new ServiceError(
    CURRENCY_IN_USE,
    `${currencyCode} can't be deleted: it is used by ${usedBy.join(' and ')}.`,
    { currencyCode, usedBy },
    HttpStatus.BAD_REQUEST,
  );
};

/** An exchange-rate feed is configured when the operator set an Open Exchange Rates app id. */
export const isFxFeedConfigured = (
  env: NodeJS.ProcessEnv = process.env,
): boolean => !!env.OPEN_EXCHANGE_RATE_APP_ID?.trim();
