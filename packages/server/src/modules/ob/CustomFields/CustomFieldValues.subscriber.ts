import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { CustomFieldsService } from './CustomFields.service';
import { CustomFieldEntityType } from './customFields.utils';

/**
 * Evenbooks M7.4a: when the engine deletes a record (posted documents are voided instead, so in
 * practice drafts and unused contacts/items), its custom field values are deleted in the same
 * transaction. Voided documents keep their values.
 */
@Injectable()
export class CustomFieldValuesSubscriber {
  constructor(private readonly fields: CustomFieldsService) {}

  public async onDeleted(
    entityType: CustomFieldEntityType,
    idKey: string,
    payload: Record<string, any>,
  ) {
    const id = Number(payload?.[idKey]);
    if (!Number.isInteger(id) || id <= 0) return;
    await this.fields.deleteValuesFor(entityType, id, payload?.trx);
  }

  @OnEvent(events.customers.onDeleted, { suppressErrors: false })
  customer(p: Record<string, any>) {
    return this.onDeleted('Customer', 'customerId', p);
  }

  @OnEvent(events.vendors.onDeleted, { suppressErrors: false })
  vendor(p: Record<string, any>) {
    return this.onDeleted('Vendor', 'vendorId', p);
  }

  @OnEvent(events.item.onDeleted, { suppressErrors: false })
  item(p: Record<string, any>) {
    return this.onDeleted('Item', 'itemId', p);
  }

  @OnEvent(events.saleInvoice.onDeleted, { suppressErrors: false })
  invoice(p: Record<string, any>) {
    return this.onDeleted('SaleInvoice', 'saleInvoiceId', p);
  }

  @OnEvent(events.saleEstimate.onDeleted, { suppressErrors: false })
  estimate(p: Record<string, any>) {
    return this.onDeleted('SaleEstimate', 'saleEstimateId', p);
  }

  @OnEvent(events.saleReceipt.onDeleted, { suppressErrors: false })
  receipt(p: Record<string, any>) {
    return this.onDeleted('SaleReceipt', 'saleReceiptId', p);
  }

  @OnEvent(events.creditNote.onDeleted, { suppressErrors: false })
  creditNote(p: Record<string, any>) {
    return this.onDeleted('CreditNote', 'creditNoteId', p);
  }

  @OnEvent(events.bill.onDeleted, { suppressErrors: false })
  bill(p: Record<string, any>) {
    return this.onDeleted('Bill', 'billId', p);
  }

  @OnEvent(events.expenses.onDeleted, { suppressErrors: false })
  expense(p: Record<string, any>) {
    return this.onDeleted('Expense', 'expenseId', p);
  }

  @OnEvent(events.vendorCredit.onDeleted, { suppressErrors: false })
  vendorCredit(p: Record<string, any>) {
    return this.onDeleted('VendorCredit', 'vendorCreditId', p);
  }
}
