/**
 * Evenbooks (A1): closes the void-vs-edit race. The HTTP interceptor rejects writes to a
 * voided document, but an edit that passed it can still be in flight while a void commits.
 * Inside the edit transaction this subscriber locks the document row (the void takes the
 * same FOR UPDATE lock, so the two serialize) and then rejects the edit if a void exists.
 */
import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import { isMissingTable } from '../BooksClosing/ClosingDate.service';
import { VOID_DOCUMENTS_BY_TYPE } from './VoidDocuments.registry';

const VOIDS_TABLE = 'obDocumentVoids';
const STRICT = { suppressErrors: false };

@Injectable()
export class VoidedDocumentEditGuardSubscriber {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  private async assertNotVoided(
    type: string,
    id: number | undefined,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const descriptor = VOID_DOCUMENTS_BY_TYPE.get(type);
    if (!descriptor || id == null) return;
    const db: any = trx ?? this.tenantKnex();
    try {
      // Serialize with VoidDocumentService, which locks the same row first.
      await db(descriptor.table).where('id', id).forUpdate().first('id');
      const voided = await db(VOIDS_TABLE)
        .where({ documentType: type, documentId: id })
        .first('id');
      if (voided) {
        throw new ServiceError(
          'DOCUMENT_VOIDED',
          'The transaction is voided and can no longer be changed.',
          { documentType: type, id },
        );
      }
    } catch (e) {
      if (isMissingTable(e)) return;
      throw e;
    }
  }

  @OnEvent(events.saleInvoice.onEditing, STRICT)
  async onSaleInvoiceEditing({ oldSaleInvoice, trx }: any) {
    await this.assertNotVoided('SaleInvoice', oldSaleInvoice?.id, trx);
  }

  @OnEvent(events.saleReceipt.onEditing, STRICT)
  async onSaleReceiptEditing({ oldSaleReceipt, trx }: any) {
    await this.assertNotVoided('SaleReceipt', oldSaleReceipt?.id, trx);
  }

  @OnEvent(events.paymentReceive.onEditing, STRICT)
  async onPaymentReceiveEditing({ oldPaymentReceive, trx }: any) {
    await this.assertNotVoided('PaymentReceive', oldPaymentReceive?.id, trx);
  }

  @OnEvent(events.creditNote.onEditing, STRICT)
  async onCreditNoteEditing({ oldCreditNote, trx }: any) {
    await this.assertNotVoided('CreditNote', oldCreditNote?.id, trx);
  }

  @OnEvent(events.bill.onEditing, STRICT)
  async onBillEditing({ oldBill, trx }: any) {
    await this.assertNotVoided('Bill', oldBill?.id, trx);
  }

  @OnEvent(events.billPayment.onEditing, STRICT)
  async onBillPaymentEditing({ oldBillPayment, trx }: any) {
    await this.assertNotVoided('BillPayment', oldBillPayment?.id, trx);
  }

  @OnEvent(events.vendorCredit.onEditing, STRICT)
  async onVendorCreditEditing({ oldVendorCredit, trx }: any) {
    await this.assertNotVoided('VendorCredit', oldVendorCredit?.id, trx);
  }

  @OnEvent(events.expenses.onEditing, STRICT)
  async onExpenseEditing({ oldExpense, trx }: any) {
    await this.assertNotVoided('Expense', oldExpense?.id, trx);
  }

  @OnEvent(events.manualJournals.onEditing, STRICT)
  async onManualJournalEditing({ oldManualJournal, trx }: any) {
    await this.assertNotVoided('Journal', oldManualJournal?.id, trx);
  }

  @OnEvent(events.inventoryAdjustment.onEditing, STRICT)
  async onInventoryAdjustmentEditing({ oldInventoryAdjustment, trx }: any) {
    await this.assertNotVoided(
      'InventoryAdjustment',
      oldInventoryAdjustment?.id,
      trx,
    );
  }
}
