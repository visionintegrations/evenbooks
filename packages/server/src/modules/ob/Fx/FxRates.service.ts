import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { ObExchangeRate } from './models/ObExchangeRate.model';
import { normalizeRateInput } from './fx-money';
import { fxError } from './fx.errors';
import { toIsoDate } from './fx-dates';
import {
  CreateExchangeRateDto,
  EditExchangeRateDto,
  ListExchangeRatesQueryDto,
} from './dtos/Fx.dto';

const present = (row: ObExchangeRate) => ({
  id: row.id,
  currencyCode: row.currencyCode,
  date: toIsoDate(row.date),
  rate: normalizeRateInput(String(row.rate)),
  source: row.source,
});

/**
 * Evenbooks M8-FX: stored rates (one per currency per date). A rate can be
 * deleted only while no ledger entry in that currency on that date uses it.
 */
@Injectable()
export class FxRatesService {
  constructor(
    @Inject(ObExchangeRate.name)
    private readonly rateModel: TenantModelProxy<typeof ObExchangeRate>,
    @Inject(AccountTransaction.name)
    private readonly transactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
    private readonly tenancyContext: TenancyContext,
  ) {}

  private rate(value: unknown): string {
    const rate = normalizeRateInput(value);
    if (!rate) {
      throw fxError(
        'INVALID_EXCHANGE_RATE',
        'The exchange rate must be greater than 0 with at most 9 decimals.',
      );
    }
    return rate;
  }

  private date(value: unknown): string {
    const date = toIsoDate(value);
    if (!date) throw fxError('INVALID_EXCHANGE_RATE', 'Enter a valid date.');
    return date;
  }

  private async assertForeign(currencyCode: string) {
    const meta = await this.tenancyContext.getTenantMetadata();
    if (currencyCode === meta?.baseCurrency) {
      throw fxError(
        'EXCHANGE_RATE_HOME_CURRENCY',
        'The home currency always has rate 1.',
      );
    }
  }

  private async assertFree(currencyCode: string, date: string, id?: number) {
    const q = this.rateModel()
      .query()
      .where('currencyCode', currencyCode)
      .where('date', date);
    if (id) q.whereNot('id', id);
    if (await q.first()) {
      throw fxError(
        'EXCHANGE_RATE_EXISTS',
        `${currencyCode} already has a rate on ${date}. Edit that rate instead.`,
      );
    }
  }

  private async find(id: number): Promise<ObExchangeRate> {
    const row = await this.rateModel().query().findById(id);
    if (!row)
      throw fxError('EXCHANGE_RATE_NOT_FOUND', 'Rate not found.', { id }, 404);
    return row;
  }

  async list(query: ListExchangeRatesQueryDto) {
    const q = this.rateModel()
      .query()
      .orderBy([
        { column: 'currencyCode', order: 'asc' },
        { column: 'date', order: 'desc' },
      ]);
    if (query?.currencyCode)
      q.where('currencyCode', query.currencyCode.toUpperCase());
    return { data: (await q).map(present) };
  }

  async create(dto: CreateExchangeRateDto) {
    const currencyCode = dto.currencyCode.toUpperCase();
    const rate = this.rate(dto.rate);
    const date = this.date(dto.date);
    await this.assertForeign(currencyCode);
    await this.assertFree(currencyCode, date);
    const user = await Promise.resolve()
      .then(() => this.tenancyContext.getSystemUser())
      .catch(() => null);
    const row = await this.rateModel()
      .query()
      .insertAndFetch({
        currencyCode,
        date,
        rate,
        source: dto.source ?? 'manual',
        userId: user?.id ?? null,
      });
    return present(row);
  }

  async edit(id: number, dto: EditExchangeRateDto) {
    const row = await this.find(id);
    const date =
      dto.date !== undefined ? this.date(dto.date) : toIsoDate(row.date);
    const rate =
      dto.rate !== undefined ? this.rate(dto.rate) : String(row.rate);
    await this.assertFree(row.currencyCode, date, id);
    const updated = await this.rateModel()
      .query()
      .patchAndFetchById(id, { date, rate, source: 'manual' });
    return present(updated);
  }

  /** Delete-if-unused: refused while a ledger entry in that currency on that date carries this rate. */
  async delete(id: number) {
    const row = await this.find(id);
    const used = await this.transactionModel()
      .query()
      .where('currencyCode', row.currencyCode)
      .where('date', toIsoDate(row.date))
      .where('exchangeRate', String(row.rate))
      .select('id')
      .first();
    if (used) {
      throw fxError(
        'EXCHANGE_RATE_IN_USE',
        'Transactions use this rate. Edit it instead of deleting it.',
      );
    }
    await this.rateModel().query().deleteById(id);
    return { id };
  }
}
