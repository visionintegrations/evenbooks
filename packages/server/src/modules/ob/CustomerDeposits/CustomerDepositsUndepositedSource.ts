import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import {
  registerUndepositedSource,
  UndepositedSource,
  UndepositedSourceItem,
} from '../BankDeposits/UndepositedSources';
import { fromMilli, toMilli, ymd } from '../BankDeposits/BankDeposits.utils';
import { ObCustomerDeposit } from './models/ObCustomerDeposit.model';
import { CUSTOMER_DEPOSIT_ITEM_TYPE } from './CustomerDeposits.utils';

/**
 * Evenbooks B1: retainers received into Undeposited Funds are A5 undeposited items
 * (type `customer_deposit`), so a bank deposit can include them.
 */
@Injectable()
export class CustomerDepositsUndepositedSource
  implements UndepositedSource, OnModuleInit
{
  readonly type = CUSTOMER_DEPOSIT_ITEM_TYPE;

  constructor(
    @Inject(ObCustomerDeposit.name)
    private readonly depositModel: TenantModelProxy<typeof ObCustomerDeposit>,
  ) {}

  onModuleInit() {
    registerUndepositedSource(this);
  }

  private toItem(d: ObCustomerDeposit): UndepositedSourceItem {
    return {
      id: d.id,
      date: ymd(d.depositDate),
      number: d.referenceNo || null,
      referenceNo: d.referenceNo || null,
      customerId: d.customerId,
      customerName: (d as any).customer?.displayName || null,
      currencyCode: d.currencyCode,
      amount: fromMilli(toMilli(d.amount)),
      description: `Customer deposit ${d.referenceNo || d.id}`,
    };
  }

  async list(accountId: number, trx?: Knex.Transaction) {
    try {
      const rows = await this.depositModel()
        .query(trx)
        .where('deposit_account_id', accountId)
        .whereNull('voided_at')
        .withGraphFetched('customer');
      return rows.map((d) => this.toItem(d));
    } catch (e: any) {
      // Tenant built before the B1 migration.
      if ((e?.nativeError?.code || e?.code) === 'ER_NO_SUCH_TABLE') return [];
      throw e;
    }
  }

  async lock(id: number, trx: Knex.Transaction) {
    const d = await this.depositModel()
      .query(trx)
      .findById(id)
      .whereNull('voided_at')
      .forUpdate();
    if (!d) return null;
    return { ...this.toItem(d), depositAccountId: d.depositAccountId };
  }
}
