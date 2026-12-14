import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Customer } from '@/modules/Customers/models/Customer';
import {
  ISaleInvoiceCreatedPayload,
  ISaleInvoiceCreatingPaylaod,
  ISaleInvoiceDeletingPayload,
  ISaleInvoiceEditedPayload,
  ISaleInvoiceEditingPayload,
} from '@/modules/SaleInvoices/SaleInvoice.types';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import {
  OB_DOCUMENT_VOIDED_EVENT,
  ObDocumentVoidedPayload,
} from '@/modules/ob/Void/Void.events';
import { ObTimeActivity } from '@/modules/ob/Time/models/ObTimeActivity.model';
import { pendingTimeLinks } from '@/modules/ob/Time/Time.context';
import {
  TimeError,
  resolveTimeInvoiceProject,
  timeError,
  timeProjectConflicts,
} from '@/modules/ob/Time/time.utils';
import { BillableChargesService } from './BillableCharges.service';
import { pendingBillableLinks, versionOf } from './BillableInvoices.service';
import {
  BillableError,
  billableError,
  fromMilli,
  rematchCharges,
  toMilli,
} from './Billables.utils';

/**
 * Evenbooks M7-3b: marks pulled charges billed inside the engine's invoice transaction, and
 * releases them when the invoice drops their lines or is deleted or voided. An invoice with
 * linked charges cannot change customer.
 */
@Injectable()
export class BillableInvoiceLinkSubscriber {
  constructor(
    private readonly charges: BillableChargesService,
    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,
    @Inject(ObTimeActivity.name)
    private readonly timeModel: TenantModelProxy<typeof ObTimeActivity>,
  ) {}

  /**
   * Locks the time entries this invoice pulls in (sorted by id). Time rows are locked BEFORE
   * charge rows, the same order as TimeInvoiceLinkSubscriber, so two invoices pulling the
   * same time and charges can't deadlock.
   */
  private async lockPendingTime(dto: any, trx: Knex.Transaction) {
    const timePending = pendingTimeLinks.get(dto);
    if (!timePending?.ids.length) return [];
    return this.timeModel()
      .query(trx)
      .whereIn('id', timePending.ids)
      .orderBy('id')
      .forUpdate();
  }

  /**
   * One invoice project for the pulled time and charges together, re-checked on the locked
   * rows (same rule and errors as TimeInvoiceLinkSubscriber, AR3a).
   */
  private checkProject(
    dto: any,
    time: { id: number; projectId?: number | null }[],
    charges: { id: number; projectId?: number | null }[],
  ) {
    const project = resolveTimeInvoiceProject(
      [
        ...time.map((t) => ({ id: t.id, projectId: t.projectId ?? null })),
        ...charges.map((c) => ({ id: c.id, projectId: c.projectId ?? null })),
      ],
      dto.projectId,
    );
    if (project !== null && Number(dto.projectId) !== project) {
      throw timeError(TimeError.TIME_PROJECT_MISMATCH);
    }
  }

  /** Locks the pulled time, then the pulled charges (each sorted by id), and re-checks them. */
  private async validatePending(dto: any, trx: Knex.Transaction) {
    const pending = pendingBillableLinks.get(dto);
    if (!pending) return;
    const time = await this.lockPendingTime(dto, trx);
    const ids = pending.charges.map((c) => c.id).sort((a, b) => a - b);
    const rows = await this.charges
      .charges()
      .query(trx)
      .whereIn('id', ids)
      .orderBy('id')
      .forUpdate();
    const customer = await this.customerModel()
      .query(trx)
      .findById(dto.customerId);
    for (const p of pending.charges) {
      const c = rows.find((r) => r.id === p.id);
      if (!c)
        throw billableError(BillableError.BILLABLE_CHARGE_NOT_FOUND, {
          id: p.id,
        });
      if (c.sourceType === 'time') {
        throw billableError(BillableError.BILLABLE_TIME_CHARGE, { id: c.id });
      }
      if (c.status !== 'unbilled') {
        throw billableError(BillableError.BILLABLE_CHARGE_NOT_OPEN, {
          id: c.id,
        });
      }
      if (Number(c.customerId) !== Number(dto.customerId)) {
        throw billableError(BillableError.BILLABLE_CUSTOMER_MISMATCH, {
          id: c.id,
        });
      }
      if (customer && customer.currencyCode !== c.currencyCode) {
        throw billableError(BillableError.BILLABLE_CURRENCY_MISMATCH, {
          id: c.id,
        });
      }
      if (
        versionOf(c.updatedAt) !== p.version ||
        toMilli(c.costAmount) !== p.costMilli
      ) {
        throw billableError(BillableError.BILLABLE_CHARGE_CHANGED, {
          id: c.id,
        });
      }
    }
    this.checkProject(dto, time, rows);
  }

  private async linkPending(
    dto: any,
    invoiceId: number,
    trx: Knex.Transaction,
  ) {
    const pending = pendingBillableLinks.get(dto);
    if (!pending) return;
    const now = new Date();
    for (const p of pending.charges) {
      const updated = await this.charges
        .charges()
        .query(trx)
        .where('id', p.id)
        .where('status', 'unbilled')
        .patch({
          status: 'billed',
          invoiceId,
          invoiceLineIndex: p.lineIndex,
          invoiceMarkupLineIndex: p.markupLineIndex,
          markupPercent: p.markupPercent,
          markupAmount: fromMilli(p.markupMilli),
          billedAt: now,
          updatedAt: now,
        } as any);
      if (updated !== 1) {
        throw billableError(BillableError.BILLABLE_CHARGE_NOT_OPEN, {
          id: p.id,
        });
      }
      const row = await this.charges.charges().query(trx).findById(p.id);
      await this.charges.adjustInvoiced(
        row!.sourceType,
        row!.sourceId,
        p.costMilli,
        trx,
      );
    }
    pendingBillableLinks.delete(dto);
  }

  private async linked(invoiceId: number, trx: Knex.Transaction) {
    try {
      return await this.charges
        .charges()
        .query(trx)
        .where('invoice_id', invoiceId)
        .where('status', 'billed')
        .orderBy('id')
        .forUpdate();
    } catch (e) {
      if (isMissingTableError(e)) return null;
      throw e;
    }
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
    // An invoice that bills charges keeps its customer: the charges belong to that customer.
    if (
      Number(saleInvoiceDTO.customerId) !== Number(oldSaleInvoice.customerId)
    ) {
      const linked = await this.linked(oldSaleInvoice.id, trx);
      if (linked?.length) {
        throw billableError(BillableError.BILLABLE_CUSTOMER_MISMATCH, {
          invoiceId: oldSaleInvoice.id,
          ids: linked.map((c) => c.id),
        });
      }
    }
    await this.validatePending(saleInvoiceDTO, trx);
  }

  @OnEvent(events.saleInvoice.onEdited, { suppressErrors: false })
  async onEdited({
    saleInvoiceDTO,
    oldSaleInvoice,
    saleInvoice,
    saleInvoiceId,
    trx,
  }: ISaleInvoiceEditedPayload) {
    const linked = await this.linked(saleInvoiceId, trx);
    if (linked === null) return;
    if (linked.length) {
      // The accounts each charge's lines were posted to, read from the invoice before the edit.
      const oldEntries = ((oldSaleInvoice as any)?.entries || []) as any[];
      const accountAt = (i: number | null | undefined) => {
        if (i == null) return null;
        const e = oldEntries.find((x) => Number(x.index) === Number(i));
        return e?.sellAccountId ? Number(e.sellAccountId) : null;
      };
      // Lines appended for charges pulled in by this same edit are not candidates.
      const pulled = new Set(
        pendingBillableLinks.get(saleInvoiceDTO)?.lineIndexes ?? [],
      );
      // A line sent without its account is matched on the account it was saved with
      // (e.g. a product line's default sell account), not on a missing value.
      // This savedAccount fallback only matters for product lines (product-less lines are filled in EditSaleInvoice).
      const savedEntries = ((saleInvoice as any)?.entries || []) as any[];
      const savedAccount = (index: number) =>
        savedEntries.find((x) => Number(x.index) === index)?.sellAccountId ??
        null;
      const entries = ((saleInvoiceDTO.entries || []) as any[])
        .map((e, k) => ({ ...e, index: Number(e.index ?? k + 1) }))
        .map((e) =>
          e.sellAccountId ? e : { ...e, sellAccountId: savedAccount(e.index) },
        )
        .filter((e) => !pulled.has(e.index));
      const { keep, release } = rematchCharges(linked, entries, (c) => ({
        costAccountId: accountAt(c.invoiceLineIndex),
        markupAccountId: accountAt(c.invoiceMarkupLineIndex),
      }));
      // AR3a: charges kept on the invoice must still match the invoice project (as time does).
      const conflicts = timeProjectConflicts(
        linked
          .filter((c) => keep.some((k) => k.id === c.id))
          .map((c) => ({ id: c.id, projectId: c.projectId ?? null })),
        saleInvoiceDTO.projectId,
      );
      if (conflicts.length) {
        throw timeError(TimeError.TIME_PROJECT_MISMATCH, { id: conflicts[0] });
      }
      await this.charges.releaseCharges(
        linked.filter((c) => release.includes(c.id)),
        trx,
      );
      for (const k of keep) {
        const c = linked.find((x) => x.id === k.id)!;
        const patch: Record<string, unknown> = {};
        if (toMilli(c.markupAmount) !== toMilli(k.markupAmount))
          patch.markupAmount = k.markupAmount;
        if (Number(c.invoiceLineIndex) !== k.lineIndex)
          patch.invoiceLineIndex = k.lineIndex;
        if ((c.invoiceMarkupLineIndex ?? null) !== k.markupLineIndex)
          patch.invoiceMarkupLineIndex = k.markupLineIndex;
        if (Object.keys(patch).length) {
          await this.charges
            .charges()
            .query(trx)
            .findById(k.id)
            .patch({ ...patch, updatedAt: new Date() } as any);
        }
      }
    }
    await this.linkPending(saleInvoiceDTO, saleInvoiceId, trx);
  }

  private async releaseForInvoice(invoiceId: number, trx: Knex.Transaction) {
    const linked = await this.linked(invoiceId, trx);
    if (linked?.length) await this.charges.releaseCharges(linked, trx);
  }

  @OnEvent(events.saleInvoice.onDeleting, { suppressErrors: false })
  async onDeleting({ saleInvoiceId, trx }: ISaleInvoiceDeletingPayload) {
    await this.releaseForInvoice(saleInvoiceId, trx);
  }

  /** A1: a voided invoice bills nothing. */
  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onVoided({ descriptor, documentId, trx }: ObDocumentVoidedPayload) {
    if (descriptor?.type !== 'SaleInvoice') return;
    await this.releaseForInvoice(documentId, trx);
  }
}
