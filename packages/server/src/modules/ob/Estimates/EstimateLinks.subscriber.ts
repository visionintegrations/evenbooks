import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { OB_DOCUMENT_VOIDED_EVENT } from '@/modules/ob/Void/Void.events';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  ISaleInvoiceCreatedPayload,
  ISaleInvoiceCreatingPaylaod,
  ISaleInvoiceDeletingPayload,
  ISaleInvoiceEditedPayload,
  ISaleInvoiceEditingPayload,
} from '@/modules/SaleInvoices/SaleInvoice.types';
import {
  ISaleEstimateDeletingPayload,
  ISaleEstimateEditedPayload,
  ISaleEstimateEditingPayload,
} from '@/modules/SaleEstimates/types/SaleEstimates.types';
import { EstimateLinksService } from './EstimateLinks.service';
import { ProgressInvoicingService } from './ProgressInvoicing.service';
import { EstimateStatusService } from './EstimateStatus.service';
import { EstimateMemoService } from './EstimateMemo.service';
import { convertedEstimateChange, ERRORS, toMilli } from './Estimates.utils';

/**
 * Evenbooks B2: keeps estimate <-> invoice links consistent with invoice and estimate writes.
 * Every handler runs in the engine's own transaction and must not suppress errors.
 */
@Injectable()
export class EstimateLinksSubscriber {
  constructor(
    private readonly links: EstimateLinksService,
    private readonly progress: ProgressInvoicingService,
    private readonly status: EstimateStatusService,
    private readonly memos: EstimateMemoService,
  ) {}

  /**
   * Lock the source estimate before the engine writes the invoice, so concurrent invoices from
   * one estimate queue on its row instead of deadlocking on the GL and contact rows later.
   */
  @OnEvent(events.saleInvoice.onCreating, { suppressErrors: false })
  async onInvoiceCreating({
    saleInvoiceDTO,
    trx,
  }: ISaleInvoiceCreatingPaylaod) {
    if (await this.progress.lockPendingEstimate(trx)) return;
    if (saleInvoiceDTO?.fromEstimateId) {
      await this.links.getEstimate(
        Number(saleInvoiceDTO.fromEstimateId),
        trx,
        true,
      );
    }
  }

  /** Progress invoice links, or the (previously missing) full conversion of `from_estimate_id`. */
  @OnEvent(events.saleInvoice.onCreated, { suppressErrors: false })
  async onInvoiceCreated({
    saleInvoiceId,
    saleInvoiceDTO,
    trx,
  }: ISaleInvoiceCreatedPayload) {
    if (await this.progress.linkPendingProgress(saleInvoiceId, trx)) return;
    if (saleInvoiceDTO?.fromEstimateId) {
      await this.links.recordFullConversion(
        Number(saleInvoiceDTO.fromEstimateId),
        saleInvoiceId,
        trx,
      );
    }
  }

  /** A progress invoice keeps its customer and may not over-invoice its estimate lines. */
  @OnEvent(events.saleInvoice.onEditing, { suppressErrors: false })
  async onInvoiceEditing({
    saleInvoiceDTO,
    oldSaleInvoice,
    trx,
  }: ISaleInvoiceEditingPayload) {
    if (!(await this.links.tablesReady())) return;
    const link = await this.links.getInvoiceLink(oldSaleInvoice.id, trx);
    if (!link || link.kind !== 'progress') return;

    const estimate = await this.links.getEstimate(link.estimateId, trx, true);
    if (
      saleInvoiceDTO.customerId &&
      Number(saleInvoiceDTO.customerId) !== Number(estimate.customerId)
    ) {
      throw new ServiceError(ERRORS.INVOICE_CUSTOMER_LOCKED);
    }
    const links = await this.links.getLinks(link.estimateId, trx, true);
    const others = this.links.lineProgress(estimate, links, oldSaleInvoice.id);
    const othersByIndex = new Map(others.map((p) => [p.index, p]));
    const amounts = ProgressInvoicingService.invoiceDtoAmounts(
      saleInvoiceDTO.entries,
    );
    for (const line of link.lines || []) {
      const p = othersByIndex.get(line.estimateEntryIndex);
      const next = amounts.get(line.invoiceEntryIndex) || 0;
      if (p && toMilli(next) > toMilli(p.remaining)) {
        throw new ServiceError(
          ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING,
          ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING,
          { index: line.estimateEntryIndex },
        );
      }
    }
  }

  /** Re-reads the linked line amounts from the edited invoice and re-derives the estimate state. */
  @OnEvent(events.saleInvoice.onEdited, { suppressErrors: false })
  async onInvoiceEdited({
    saleInvoiceDTO,
    saleInvoiceId,
    trx,
  }: ISaleInvoiceEditedPayload) {
    if (!(await this.links.tablesReady())) return;
    const link = await this.links.getInvoiceLink(saleInvoiceId, trx);
    if (!link || link.kind !== 'progress') return;
    const amounts = ProgressInvoicingService.invoiceDtoAmounts(
      saleInvoiceDTO.entries,
    );
    await this.links.updateLineAmounts(link, amounts, trx);
    await this.links.syncConversion(link.estimateId, trx);
  }

  @OnEvent(events.saleInvoice.onDeleting, { suppressErrors: false })
  async onInvoiceDeleting({ saleInvoiceId, trx }: ISaleInvoiceDeletingPayload) {
    await this.links.removeInvoiceLinks(saleInvoiceId, trx);
  }

  /** A1: a voided invoice releases its estimate like a deleted one. */
  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onInvoiceVoided({
    descriptor,
    documentId,
    trx,
  }: {
    descriptor: { type: string };
    documentId: number;
    trx: Knex.Transaction;
  }) {
    if (descriptor?.type !== 'SaleInvoice') return;
    await this.links.releaseVoidedInvoice(documentId, trx);
  }

  /**
   * An invoiced estimate keeps its customer and each invoiced line stays >= invoiced-to-date.
   * A fully converted estimate (`full` link) keeps its lines, discount and adjustment exactly:
   * only free text (memo, descriptions, dates) can change, as in QuickBooks Online.
   */
  @OnEvent(events.saleEstimate.onEditing, { suppressErrors: false })
  async onEstimateEditing({
    oldSaleEstimate,
    estimateDTO,
    trx,
  }: ISaleEstimateEditingPayload) {
    if (!(await this.links.tablesReady())) return;
    const estimate = await this.links.getEstimate(
      oldSaleEstimate.id,
      trx,
      true,
    );
    const links = await this.links.getLinks(oldSaleEstimate.id, trx, true);
    if (links.length === 0) return;
    if (
      estimateDTO.customerId &&
      Number(estimateDTO.customerId) !== Number(oldSaleEstimate.customerId)
    ) {
      throw new ServiceError(ERRORS.ESTIMATE_CUSTOMER_LOCKED);
    }
    if (links.some((l) => l.kind === 'full')) {
      const changed = convertedEstimateChange(estimate, estimateDTO as any);
      if (changed) {
        throw new ServiceError(
          ERRORS.ESTIMATE_CONVERTED_LINES_LOCKED,
          'A converted estimate keeps its lines and amounts.',
          { field: changed },
        );
      }
      return;
    }
    const invoiced = this.links.invoicedByIndex(links);
    const amounts = ProgressInvoicingService.invoiceDtoAmounts(
      estimateDTO.entries as any[],
    );
    for (const [index, amount] of invoiced) {
      if (toMilli(amounts.get(index) || 0) < toMilli(amount)) {
        throw new ServiceError(
          ERRORS.ESTIMATE_LINE_BELOW_INVOICED,
          ERRORS.ESTIMATE_LINE_BELOW_INVOICED,
          { index, invoiced: amount },
        );
      }
    }
  }

  /** Line edits can complete or reopen a progress-invoiced estimate. */
  @OnEvent(events.saleEstimate.onEdited, { suppressErrors: false })
  async onEstimateEdited({ estimateId, trx }: ISaleEstimateEditedPayload) {
    if (!trx || !(await this.links.tablesReady())) return;
    const links = await this.links.getLinks(estimateId, trx);
    if (links.some((l) => l.kind === 'progress')) {
      await this.links.syncConversion(estimateId, trx);
    }
  }

  @OnEvent(events.saleEstimate.onDeleting, { suppressErrors: false })
  async onEstimateDeleting({
    oldSaleEstimate,
    trx,
  }: ISaleEstimateDeletingPayload) {
    if (!(await this.links.tablesReady())) return;
    await this.links.getEstimate(oldSaleEstimate.id, trx, true);
    const links = await this.links.getLinks(oldSaleEstimate.id, trx, true);
    if (links.length > 0) throw new ServiceError(ERRORS.ESTIMATE_HAS_INVOICES);
    await this.links.deleteResponse(oldSaleEstimate.id, trx);
    await this.memos.deleteMemo(oldSaleEstimate.id, trx);
    // The token lives in the system DB (outside this transaction); a deleted estimate's link
    // must not stay live.
    await this.status.revokeAcceptanceLink(oldSaleEstimate.id);
  }
}
