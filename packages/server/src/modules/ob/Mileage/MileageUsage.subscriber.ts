import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import { MileageError, mileageError } from './mileage.utils';

/**
 * Evenbooks M7-3d: a customer that trips refer to is refused with a 400
 * CUSTOMER_HAS_TRIPS before the engine deletes it (the ob_trips.customer_id foreign
 * key would otherwise fail the delete with a 500). Vehicles are guarded by
 * VEHICLE_IN_USE in MileageService.
 */
@Injectable()
export class MileageUsageSubscriber {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  @OnEvent(events.customers.onDeleting, { suppressErrors: false })
  async onCustomerDeleting({ customerId }: { customerId: number }) {
    let used = false;
    try {
      used = !!(await this.tenantKnex()('obTrips')
        .where({ customerId })
        .first('id'));
    } catch (e) {
      if (!isMissingTableError(e)) throw e;
    }
    if (used) throw mileageError(MileageError.CUSTOMER_HAS_TRIPS);
  }
}
