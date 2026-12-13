import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { ExternalIdsService } from './ExternalIds.service';

type CreatedPayload = DeletedPayload;

interface DeletedPayload {
  trx?: Knex.Transaction;
  [key: string]: unknown;
}

/**
 * Evenbooks A6: an upsert's create inserts its link inside the engine's create transaction,
 * and a deleted record loses its external ids (in the delete's transaction).
 */
@Injectable()
export class ExternalIdsSubscriber {
  constructor(private readonly externalIds: ExternalIdsService) {}

  @OnEvent(events.customers.onCreated, { suppressErrors: false })
  onCustomerCreated(p: CreatedPayload) {
    return this.externalIds.linkPendingCreate(
      'customer',
      Number(p.customerId),
      p.trx,
    );
  }

  @OnEvent(events.vendors.onCreated, { suppressErrors: false })
  onVendorCreated(p: CreatedPayload) {
    return this.externalIds.linkPendingCreate(
      'vendor',
      Number(p.vendorId),
      p.trx,
    );
  }

  @OnEvent(events.item.onCreated, { suppressErrors: false })
  onItemCreated(p: CreatedPayload) {
    return this.externalIds.linkPendingCreate('item', Number(p.itemId), p.trx);
  }

  @OnEvent(events.saleInvoice.onCreated, { suppressErrors: false })
  onInvoiceCreated(p: CreatedPayload) {
    return this.externalIds.linkPendingCreate(
      'invoice',
      Number(p.saleInvoiceId),
      p.trx,
    );
  }

  @OnEvent(events.saleEstimate.onCreated, { suppressErrors: false })
  onEstimateCreated(p: CreatedPayload) {
    return this.externalIds.linkPendingCreate(
      'estimate',
      Number(p.saleEstimateId),
      p.trx,
    );
  }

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
