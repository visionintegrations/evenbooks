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
 * and a deleted record of any linkable type loses its external ids (in the delete's transaction).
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

  @OnEvent(events.accounts.onDeleted, { suppressErrors: false })
  onAccountDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'account',
      Number(p.accountId),
      p.trx,
    );
  }

  @OnEvent(events.manualJournals.onDeleted, { suppressErrors: false })
  onManualJournalDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'manual_journal',
      Number(p.manualJournalId),
      p.trx,
    );
  }

  @OnEvent(events.expenses.onDeleted, { suppressErrors: false })
  onExpenseDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'expense',
      Number(p.expenseId),
      p.trx,
    );
  }

  @OnEvent(events.saleReceipt.onDeleted, { suppressErrors: false })
  onReceiptDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'receipt',
      Number(p.saleReceiptId),
      p.trx,
    );
  }

  @OnEvent(events.paymentReceive.onDeleted, { suppressErrors: false })
  onPaymentReceivedDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'payment_received',
      Number(p.paymentReceiveId),
      p.trx,
    );
  }

  @OnEvent(events.bill.onDeleted, { suppressErrors: false })
  onBillDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity('bill', Number(p.billId), p.trx);
  }

  @OnEvent(events.billPayment.onDeleted, { suppressErrors: false })
  onBillPaymentDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'bill_payment',
      Number(p.billPaymentId),
      p.trx,
    );
  }

  @OnEvent(events.creditNote.onDeleted, { suppressErrors: false })
  onCreditNoteDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'credit_note',
      Number(p.creditNoteId),
      p.trx,
    );
  }

  // Evenbooks G38 slice 2: vendor credits have external ids (file import).
  @OnEvent(events.vendorCredit.onDeleted, { suppressErrors: false })
  onVendorCreditDeleted(p: DeletedPayload) {
    return this.externalIds.removeForEntity(
      'vendor_credit',
      Number(p.vendorCreditId),
      p.trx,
    );
  }
}
