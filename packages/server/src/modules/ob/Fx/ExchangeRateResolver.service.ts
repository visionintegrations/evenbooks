import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ObExchangeRate } from './models/ObExchangeRate.model';
import { normalizeRateInput } from './fx-money';
import { fxError } from './fx.errors';
import { toIsoDate } from './fx-dates';

export const HOME_RATE = '1.000000000';

/**
 * Evenbooks M8-FX R5: the rate of a foreign document is the latest stored
 * rate on or before the document date. None stored: EXCHANGE_RATE_REQUIRED
 * (never a silent 1). Home-currency documents are always rate 1.
 */
@Injectable()
export class ExchangeRateResolver {
  constructor(
    @Inject(ObExchangeRate.name)
    private readonly rateModel: TenantModelProxy<typeof ObExchangeRate>,
    private readonly tenancyContext: TenancyContext,
  ) {}

  async baseCurrency(): Promise<string | null> {
    const meta = await this.tenancyContext.getTenantMetadata();
    return meta?.baseCurrency ?? null;
  }

  /** Returns the canonical rate string (9 decimals). */
  async resolve(
    currencyCode: string,
    date: unknown,
    trx?: Knex.Transaction,
  ): Promise<string> {
    return (await this.resolveDetail(currencyCode, date, trx)).rate;
  }

  /** The rate and the date of the stored row it came from (null for home). */
  async resolveDetail(
    currencyCode: string,
    date: unknown,
    trx?: Knex.Transaction,
  ): Promise<{ rate: string; rateDate: string | null }> {
    const base = await this.baseCurrency();
    if (!currencyCode || currencyCode === base) {
      return { rate: HOME_RATE, rateDate: null };
    }
    const isoDate = toIsoDate(date);
    const row = isoDate
      ? await this.rateModel()
          .query(trx)
          .where('currencyCode', currencyCode)
          .where('date', '<=', isoDate)
          .orderBy('date', 'desc')
          .first()
      : undefined;
    const rate = row ? normalizeRateInput(String(row.rate)) : null;
    if (!rate) {
      throw fxError(
        'EXCHANGE_RATE_REQUIRED',
        `Enter an exchange rate for ${currencyCode}: no rate is stored on or before ${isoDate ?? 'the document date'}.`,
        { currencyCode, date: isoDate },
      );
    }
    return { rate, rateDate: toIsoDate(row!.date) };
  }
}
