import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { ExternalIdsService } from './ExternalIds.service';

interface DeletedPayload {
  trx?: Knex.Transaction;
  [key: string]: unknown;
}

/** Evenbooks A6: a deleted record loses its external ids (in the delete's transaction). */
@Injectable()
export class ExternalIdsSubscriber {
  constructor(private readonly externalIds: ExternalIdsService) {}

  @OnEvent(events.customers.onDeleted, { suppressErrors: false })
  onCustomerDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'customer',
      Number(p.customerId),
      p.trx,
    );
  }

  @OnEvent(events.vendors.onDeleted, { suppressErrors: false })
  onVendorDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'vendor',
      Number(p.vendorId),
      p.trx,
    );
  }

  @OnEvent(events.item.onDeleted, { suppressErrors: false })
  onItemDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity('item', Number(p.itemId), p.trx);
  }

  @OnEvent(events.saleInvoice.onDeleted, { suppressErrors: false })
  onInvoiceDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'invoice',
      Number(p.saleInvoiceId),
      p.trx,
    );
  }

  @OnEvent(events.saleEstimate.onDeleted, { suppressErrors: false })
  onEstimateDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'estimate',
      Number(p.saleEstimateId),
      p.trx,
    );
  }
}
