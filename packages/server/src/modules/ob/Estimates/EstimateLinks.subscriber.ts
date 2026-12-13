import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  ISaleInvoiceCreatedPayload,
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
import { ERRORS, toMilli } from './Estimates.utils';

/**
 * Evenbooks B2: keeps estimate <-> invoice links consistent with invoice and estimate writes.
 * Every handler runs in the engine's own transaction and must not suppress errors.
 */
@Injectable()
export class EstimateLinksSubscriber {
  constructor(
    private readonly links: EstimateLinksService,
    private readonly progress: ProgressInvoicingService,
  ) {}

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
    const links = await this.links.getLinks(link.estimateId, trx);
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

  /** An invoiced estimate keeps its customer and each invoiced line stays >= invoiced-to-date. */
  @OnEvent(events.saleEstimate.onEditing, { suppressErrors: false })
  async onEstimateEditing({
    oldSaleEstimate,
    estimateDTO,
    trx,
  }: ISaleEstimateEditingPayload) {
    if (!(await this.links.tablesReady())) return;
    const links = await this.links.getLinks(oldSaleEstimate.id, trx);
    if (links.length === 0) return;
    if (
      estimateDTO.customerId &&
      Number(estimateDTO.customerId) !== Number(oldSaleEstimate.customerId)
    ) {
      throw new ServiceError(ERRORS.ESTIMATE_CUSTOMER_LOCKED);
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
    const links = await this.links.getLinks(oldSaleEstimate.id, trx);
    if (links.length > 0) throw new ServiceError(ERRORS.ESTIMATE_HAS_INVOICES);
    await this.links.deleteResponse(oldSaleEstimate.id, trx);
  }
}
