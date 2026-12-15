import { Knex } from 'knex';
import type { ObBillableCharge } from './models/ObBillableCharge.model';

/**
 * Evenbooks M7-3d-c: emitted (awaited, inside the release transaction) after billed charges
 * return to unbilled (invoice void, delete, or a charge line taken off an edited invoice).
 * `charges` are the rows as they were before the release. Listeners must use the payload
 * `trx`. The mileage module listens to re-price released trip charges at the current rate.
 */
export const OB_BILLABLE_CHARGES_RELEASED = 'ob.billable.chargesReleased';

export interface ObBillableChargesReleasedPayload {
  charges: ObBillableCharge[];
  trx: Knex.Transaction;
}
