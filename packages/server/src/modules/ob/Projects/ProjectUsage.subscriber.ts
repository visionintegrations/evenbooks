import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';

export const CONTACT_IN_USE_BY_PROJECTS = 'CONTACT_IN_USE_BY_PROJECTS';
export const ITEM_IN_USE_BY_TIME = 'ITEM_IN_USE_BY_TIME';

const inUse = (type: string, message: string) =>
  new ServiceError(type, message, undefined, HttpStatus.BAD_REQUEST);

/**
 * Evenbooks M7.2: a customer, vendor or item that projects or time entries refer to is
 * refused with a 400 "in use" error before the engine deletes it (the foreign keys
 * would otherwise fail the delete with a 500, and vendor workers have no foreign key).
 */
@Injectable()
export class ProjectUsageSubscriber {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  private async used(
    table: string,
    where: Record<string, unknown>,
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    try {
      return !!(await (trx || this.tenantKnex())(table)
        .where(where)
        .first('id'));
    } catch (e) {
      if (isMissingTableError(e)) return false;
      throw e;
    }
  }

  private async assertContactFree(
    where: Array<[string, Record<string, unknown>]>,
  ) {
    for (const [table, w] of where) {
      if (await this.used(table, w)) {
        throw inUse(
          CONTACT_IN_USE_BY_PROJECTS,
          'This contact is used by a project or time entries. Make it inactive instead.',
        );
      }
    }
  }

  @OnEvent(events.customers.onDeleting, { suppressErrors: false })
  async onCustomerDeleting({ customerId }: { customerId: number }) {
    await this.assertContactFree([
      ['projects', { contactId: customerId }],
      ['obTimeActivities', { customerId }],
    ]);
  }

  @OnEvent(events.vendors.onDeleting, { suppressErrors: false })
  async onVendorDeleting({ vendorId }: { vendorId: number }) {
    await this.assertContactFree([
      ['obTimeActivities', { workerType: 'vendor', workerId: vendorId }],
    ]);
  }

  @OnEvent(events.item.onDeleting, { suppressErrors: false })
  async onItemDeleting({
    oldItem,
    trx,
  }: {
    oldItem: { id: number };
    trx?: Knex.Transaction;
  }) {
    if (await this.used('obTimeActivities', { itemId: oldItem?.id }, trx)) {
      throw inUse(
        ITEM_IN_USE_BY_TIME,
        'This product or service is used by time entries. Make it inactive instead.',
      );
    }
  }
}
