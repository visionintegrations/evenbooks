import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import {
  ISaleInvoiceCreatedPayload,
  ISaleInvoiceCreatingPaylaod,
  ISaleInvoiceDeletingPayload,
  ISaleInvoiceEditedPayload,
  ISaleInvoiceEditingPayload,
} from '@/modules/SaleInvoices/SaleInvoice.types';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import { ObDelayedTransaction } from './models/ObDelayedTransaction.model';
import {
  DelayedError,
  delayedError,
  entriesTotalMilli,
  unmatchedDelayedDocs,
  validateDelayedForInvoice,
} from './DelayedTransactions.utils';
import { pendingDelayedLinks, versionOf } from './DelayedTransactions.context';
import { OB_DOCUMENT_VOIDED_EVENT } from '@/modules/ob/Void/VoidDocument.service';

/**
 * Evenbooks B3: links delayed charges/credits to the invoice that pulled them (inside the
 * engine's transaction) and re-opens them when the invoice drops their lines, changes
 * customer, or is deleted or voided (A1).
 */
@Injectable()
export class DelayedInvoiceLinkSubscriber {
  constructor(
    @Inject(ObDelayedTransaction.name)
    private readonly docModel: TenantModelProxy<typeof ObDelayedTransaction>,
  ) {}

  /** Locks and re-validates the pulled documents. */
  private async validatePending(
    dto: any,
    trx: Knex.Transaction,
    invoiceId?: number,
  ) {
    const pending = pendingDelayedLinks.get(dto);
    if (!pending) return;
    const docs = await this.docModel()
      .query(trx)
      .whereIn('id', pending.ids)
      .forUpdate();
    validateDelayedForInvoice(docs, pending.ids, dto.customerId, invoiceId);
    for (const doc of docs) {
      if (versionOf(doc.updatedAt) !== pending.versions.get(doc.id)) {
        throw delayedError(DelayedError.DELAYED_TRANSACTION_CHANGED, {
          id: doc.id,
        });
      }
    }
    if (entriesTotalMilli(dto.entries || []) < 0) {
      throw delayedError(DelayedError.DELAYED_CREDIT_EXCEEDS_INVOICE);
    }
  }

  private async linkPending(
    dto: any,
    invoiceId: number,
    trx: Knex.Transaction,
  ) {
    const pending = pendingDelayedLinks.get(dto);
    if (!pending) return;
    const updated = await this.docModel()
      .query(trx)
      .whereIn('id', pending.ids)
      .where('status', 'open')
      .patch({ status: 'closed', invoiceId, closedAt: new Date() } as any);
    if (updated !== pending.ids.length) {
      throw delayedError(DelayedError.DELAYED_TRANSACTION_NOT_OPEN);
    }
    pendingDelayedLinks.delete(dto);
  }

  private async reopen(ids: number[], trx: Knex.Transaction) {
    if (!ids.length) return;
    await this.docModel()
      .query(trx)
      .whereIn('id', ids)
      .patch({ status: 'open', invoiceId: null, closedAt: null } as any);
  }

  @OnEvent(events.saleInvoice.onCreating, { suppressErrors: false })
  async onCreating({ saleInvoiceDTO, trx }: ISaleInvoiceCreatingPaylaod) {
    await this.validatePending(saleInvoiceDTO, trx);
  }

  @OnEvent(events.saleInvoice.onCreated, { suppressErrors: false })
  async onCreated({
    saleInvoiceDTO,
    saleInvoiceId,
    trx,
  }: ISaleInvoiceCreatedPayload) {
    await this.linkPending(saleInvoiceDTO, saleInvoiceId, trx);
  }

  @OnEvent(events.saleInvoice.onEditing, { suppressErrors: false })
  async onEditing({
    saleInvoiceDTO,
    oldSaleInvoice,
    trx,
  }: ISaleInvoiceEditingPayload) {
    await this.validatePending(saleInvoiceDTO, trx, oldSaleInvoice.id);
  }

  @OnEvent(events.saleInvoice.onEdited, { suppressErrors: false })
  async onEdited({
    saleInvoiceDTO,
    oldSaleInvoice,
    saleInvoiceId,
    trx,
  }: ISaleInvoiceEditedPayload) {
    let linked: ObDelayedTransaction[];
    try {
      linked = await this.docModel()
        .query(trx)
        .where('invoice_id', saleInvoiceId)
        .withGraphFetched('lines')
        .forUpdate();
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
    const customerChanged =
      Number(saleInvoiceDTO.customerId) !== Number(oldSaleInvoice.customerId);
    // Lines appended for documents pulled by this same request don't count as matches.
    const entries = [...((saleInvoiceDTO.entries || []) as any[])];
    const pending = pendingDelayedLinks.get(saleInvoiceDTO);
    if (pending?.appendedCount) entries.splice(-pending.appendedCount);
    const reopenIds = customerChanged
      ? linked.map((d) => d.id)
      : unmatchedDelayedDocs(linked, entries);
    await this.reopen(reopenIds, trx);
    await this.linkPending(saleInvoiceDTO, saleInvoiceId, trx);
  }

  /** Re-opens every delayed doc the invoice pulled (it no longer bills them). */
  private async reopenForInvoice(invoiceId: number, trx: Knex.Transaction) {
    try {
      const linked = await this.docModel()
        .query(trx)
        .where('invoice_id', invoiceId)
        .forUpdate();
      await this.reopen(
        linked.map((d) => d.id),
        trx,
      );
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
  }

  @OnEvent(events.saleInvoice.onDeleting, { suppressErrors: false })
  async onDeleting({ saleInvoiceId, trx }: ISaleInvoiceDeletingPayload) {
    await this.reopenForInvoice(saleInvoiceId, trx);
  }

  /** A1: posted invoices are voided, not deleted; a voided invoice bills nothing. */
  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onVoided({
    descriptor,
    documentId,
    trx,
  }: {
    descriptor: { type: string };
    documentId: number;
    trx: Knex.Transaction;
  }) {
    if (descriptor?.type !== 'SaleInvoice') return;
    await this.reopenForInvoice(documentId, trx);
  }
}
