import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '../../System/models/TenantBaseModel';
import { Currency } from '../models/Currency.model';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { ERRORS } from '../Currencies.constants';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { assertCurrencyNotInUse } from '@/modules/ob/Fx/currency-in-use';

@Injectable()
export class DeleteCurrencyService {
  constructor(
    @Inject(Currency.name)
    private readonly currencyModel: TenantModelProxy<typeof Currency>,
    private readonly tenancyContext: TenancyContext,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  /**
   * Delete the given currency code.
   * @param {string} currencyCode
   * @return {Promise<void>}
   */
  public async deleteCurrency(code: string): Promise<void> {
    // Evenbooks M8-FX: codes are stored upper-case; `/currencies/usd` must hit the same checks.
    const currencyCode = code.toUpperCase();
    await this.currencyModel()
      .query()
      .findOne('currency_code', currencyCode)
      .throwIfNotFound();

    // Validate currency code not equals base currency.
    await this.validateCannotDeleteBaseCurrency(currencyCode);

    // Evenbooks M8-FX: refuse a currency still used by a contact, account or transaction.
    await assertCurrencyNotInUse(this.tenantKnex, currencyCode);

    await this.currencyModel()
      .query()
      .where('currency_code', currencyCode)
      .delete();
  }

  /**
   * Validate cannot delete base currency.
   * @param {string} currencyCode
   */
  private async validateCannotDeleteBaseCurrency(currencyCode: string) {
    const tenant = await this.tenancyContext.getTenant(true);

    if (tenant.metadata.baseCurrency === currencyCode) {
      throw new ServiceError(ERRORS.CANNOT_DELETE_BASE_CURRENCY);
    }
  }
}
