import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import {
  OB_DOCUMENT_VOIDED_EVENT,
  ObDocumentVoidedPayload,
} from '@/modules/ob/Void/Void.events';
import { ObTimeActivity } from './models/ObTimeActivity.model';
import {
  TimeError,
  matchTimeToLines,
  resolveTimeInvoiceProject,
  timeError,
  timeProjectConflicts,
  validateTimeForInvoice,
  validateTimeInvoiceCurrency,
} from './time.utils';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { pendingTimeLinks, versionOf } from './Time.context';

/**
 * Evenbooks M7.2 (AR3, AR5, AR6): links billable time to the invoice that pulled it
 * (inside the engine's transaction, rows locked FOR UPDATE in id order) and returns it
 * to Unbilled when the invoice drops its line, changes customer, or is deleted or voided.
 */
@Injectable()
export class TimeInvoiceLinkSubscriber {
  constructor(
    @Inject(ObTimeActivity.name)
    private readonly timeModel: TenantModelProxy<typeof ObTimeActivity>,
    @Inject(ItemEntry.name)
    private readonly entryModel: TenantModelProxy<typeof ItemEntry>,
    private readonly tenancyContext: TenancyContext,
  ) {}

  private async validatePending(
    dto: any,
    trx: Knex.Transaction,
    invoiceId?: number,
  ) {
    const pending = pendingTimeLinks.get(dto);
    if (!pending) return;
    const rows = await this.timeModel()
      .query(trx)
      .whereIn('id', pending.ids)
      .orderBy('id')
      .forUpdate();
    validateTimeForInvoice(
      rows as any,
      pending.ids,
      Number(dto.customerId),
      invoiceId,
    );
    // M8-FX R16: no home-currency time on a foreign-currency invoice.
    const customer = await trx('contacts')
      .where('id', Number(dto.customerId))
      .first('currency_code as currencyCode');
    const meta = await this.tenancyContext.getTenantMetadata();
    validateTimeInvoiceCurrency(customer?.currencyCode, meta?.baseCurrency);
    // AR3a, re-checked under the row locks: time posts under its own project.
    const project = resolveTimeInvoiceProject(rows as any, dto.projectId);
    if (project !== null && Number(dto.projectId) !== project) {
      throw timeError(TimeError.TIME_PROJECT_MISMATCH);
    }
    for (const row of rows) {
      if (versionOf(row.updatedAt) !== pending.versions.get(row.id)) {
        throw timeError(TimeError.TIME_ACTIVITY_CHANGED, { id: row.id });
      }
    }
  }

  private async savedLines(invoiceId: number, trx: Knex.Transaction) {
    const lines = await this.entryModel()
      .query(trx)
      .where('reference_type', 'SaleInvoice')
      .where('reference_id', invoiceId);
    return lines.map((l: any) => ({
      index: Number(l.index),
      itemId: l.itemId,
      quantity: l.quantity,
      rate: l.rate,
    }));
  }

  private async linkPending(
    dto: any,
    invoiceId: number,
    trx: Knex.Transaction,
    lines: Awaited<ReturnType<TimeInvoiceLinkSubscriber['savedLines']>>,
  ) {
    const pending = pendingTimeLinks.get(dto);
    if (!pending) return;
    const rows = await this.timeModel()
      .query(trx)
      .whereIn('id', pending.ids)
      .orderBy('id')
      .forUpdate();
    for (let i = 0; i < pending.ids.length; i += 1) {
      const id = pending.ids[i];
      const index = pending.indexes[i];
      const row = rows.find((r) => r.id === id);
      const line = lines.find((l) => l.index === index);
      // The appended line must still be on the saved invoice, unchanged.
      if (!row || !line || !matchTimeToLines([row as any], [line]).has(id)) {
        throw timeError(TimeError.TIME_ACTIVITY_CHANGED, { id });
      }
      const updated = await this.timeModel()
        .query(trx)
        .where('id', id)
        .where('status', 'unbilled')
        .where('billable', true)
        .patch({
          status: 'billed',
          invoiceId,
          invoiceLineIndex: index,
          billedAt: new Date(),
        } as any);
      if (updated !== 1) {
        throw timeError(TimeError.TIME_ACTIVITY_NOT_UNBILLED, { id });
      }
    }
    pendingTimeLinks.delete(dto);
  }

  private async release(ids: number[], trx: Knex.Transaction) {
    if (!ids.length) return;
    await this.timeModel()
      .query(trx)
      .whereIn('id', ids)
      .patch({
        status: 'unbilled',
        invoiceId: null,
        invoiceLineIndex: null,
        billedAt: null,
      } as any);
  }

  @OnEvent(events.saleInvoice.onCreating, { suppressErrors: false })
  async onCreating({ saleInvoiceDTO, trx }: any) {
    await this.validatePending(saleInvoiceDTO, trx);
  }

  @OnEvent(events.saleInvoice.onCreated, { suppressErrors: false })
  async onCreated({ saleInvoiceDTO, saleInvoiceId, trx }: any) {
    if (!pendingTimeLinks.get(saleInvoiceDTO)) return;
    const lines = await this.savedLines(saleInvoiceId, trx);
    await this.linkPending(saleInvoiceDTO, saleInvoiceId, trx, lines);
  }

  @OnEvent(events.saleInvoice.onEditing, { suppressErrors: false })
  async onEditing({ saleInvoiceDTO, oldSaleInvoice, trx }: any) {
    await this.validatePending(saleInvoiceDTO, trx, oldSaleInvoice.id);
  }

  /**
   * Re-matches linked time to the saved lines (item, hours, rate); unmatched entries,
   * or all of them when the customer changed, go back to Unbilled.
   */
  @OnEvent(events.saleInvoice.onEdited, { suppressErrors: false })
  async onEdited({ saleInvoiceDTO, oldSaleInvoice, saleInvoiceId, trx }: any) {
    let linked: ObTimeActivity[];
    try {
      linked = await this.timeModel()
        .query(trx)
        .where('invoice_id', saleInvoiceId)
        .orderBy('id')
        .forUpdate();
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
    const pending = pendingTimeLinks.get(saleInvoiceDTO);
    if (!linked.length && !pending) return;
    const lines = await this.savedLines(saleInvoiceId, trx);
    const customerChanged =
      Number(saleInvoiceDTO.customerId) !== Number(oldSaleInvoice.customerId);
    if (customerChanged) {
      await this.release(
        linked.map((t) => t.id),
        trx,
      );
    } else if (linked.length) {
      const reserved = new Set(pending?.indexes || []);
      const matched = matchTimeToLines(
        linked as any,
        lines.filter((l) => !reserved.has(l.index)),
      );
      // AR3a: time kept on the invoice must still match the invoice project.
      const conflicts = timeProjectConflicts(
        linked.filter((t) => matched.has(t.id)) as any,
        saleInvoiceDTO.projectId,
      );
      if (conflicts.length) {
        throw timeError(TimeError.TIME_PROJECT_MISMATCH, { id: conflicts[0] });
      }
      await this.release(
        linked.filter((t) => !matched.has(t.id)).map((t) => t.id),
        trx,
      );
      for (const t of linked) {
        const index = matched.get(t.id);
        if (index !== undefined && index !== t.invoiceLineIndex) {
          await this.timeModel()
            .query(trx)
            .where('id', t.id)
            .patch({ invoiceLineIndex: index } as any);
        }
      }
    }
    await this.linkPending(saleInvoiceDTO, saleInvoiceId, trx, lines);
  }

  private async releaseForInvoice(invoiceId: number, trx: Knex.Transaction) {
    try {
      const linked = await this.timeModel()
        .query(trx)
        .where('invoice_id', invoiceId)
        .orderBy('id')
        .forUpdate();
      await this.release(
        linked.map((t) => t.id),
        trx,
      );
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
  }

  @OnEvent(events.saleInvoice.onDeleting, { suppressErrors: false })
  async onDeleting({ saleInvoiceId, trx }: any) {
    await this.releaseForInvoice(saleInvoiceId, trx);
  }

  /** A1: a voided invoice bills nothing; its time returns to Unbilled. */
  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onVoided({ descriptor, documentId, trx }: ObDocumentVoidedPayload) {
    if (descriptor?.type !== 'SaleInvoice') return;
    await this.releaseForInvoice(documentId, trx);
  }
}
