import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import { sortBy } from 'lodash';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { SaleEstimate } from '@/modules/SaleEstimates/models/SaleEstimate';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ConvertSaleEstimate } from '@/modules/SaleEstimates/commands/ConvetSaleEstimate.service';
import { ObEstimateInvoice } from './models/ObEstimateInvoice.model';
import { ObEstimateInvoiceLine } from './models/ObEstimateInvoiceLine.model';
import { ObEstimateResponse } from './models/ObEstimateResponse.model';
import {
  buildLineProgress,
  buildStatusRows,
  ERRORS,
  EstimateStatusRow,
  isFullyInvoiced,
  LineProgress,
  toMilli,
  fromMilli,
} from './Estimates.utils';

const readyTenants = new Set<string>();

/**
 * Evenbooks B2: estimate -> invoice link storage, invoiced-to-date and the converted state.
 */
@Injectable()
export class EstimateLinksService {
  constructor(
    private readonly cls: ClsService,
    private readonly convertSaleEstimate: ConvertSaleEstimate,

    @Inject(SaleEstimate.name)
    private readonly saleEstimateModel: TenantModelProxy<typeof SaleEstimate>,

    @Inject(ItemEntry.name)
    private readonly itemEntryModel: TenantModelProxy<typeof ItemEntry>,

    @Inject(ObEstimateInvoice.name)
    private readonly linkModel: TenantModelProxy<typeof ObEstimateInvoice>,

    @Inject(ObEstimateInvoiceLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObEstimateInvoiceLine>,

    @Inject(ObEstimateResponse.name)
    private readonly responseModel: TenantModelProxy<typeof ObEstimateResponse>,
  ) {}

  /** Tenants built before the B2 migration have no link tables; skip link writes for them. */
  async tablesReady(): Promise<boolean> {
    const org = String(this.cls.get('organizationId'));
    if (readyTenants.has(org)) return true;
    // Not schema.hasTable(): its information_schema binding skips the UPPER_SNAKE identifier
    // mapper, so it is always false on case-sensitive (Linux) MySQL.
    try {
      await this.linkModel().query().select('id').limit(1);
    } catch (e) {
      const code = e?.nativeError?.code ?? e?.code;
      if (code === 'ER_NO_SUCH_TABLE') return false;
      throw e;
    }
    readyTenants.add(org);
    return true;
  }

  notFound(): ServiceError {
    return new ServiceError(
      ERRORS.ESTIMATE_NOT_FOUND,
      'Estimate not found.',
      null,
      HttpStatus.NOT_FOUND,
    );
  }

  /** The estimate (with entries), optionally locked FOR UPDATE in `trx`. */
  async getEstimate(
    estimateId: number,
    trx?: Knex.Transaction,
    lock = false,
  ): Promise<SaleEstimate> {
    const q = this.saleEstimateModel().query(trx).findById(estimateId);
    if (lock) q.forUpdate();
    const estimate = await q;
    if (!estimate) throw this.notFound();
    const entries = await this.itemEntryModel()
      .query(trx)
      .where('referenceType', 'SaleEstimate')
      .where('referenceId', estimateId)
      .withGraphFetched('item');
    estimate.entries = sortBy(entries, 'index');
    return estimate;
  }

  /** List statuses for many estimates: three queries, not one summary per estimate. */
  async statusRows(ids: number[]): Promise<EstimateStatusRow[]> {
    if (!ids.length) return [];
    const estimates = await this.saleEstimateModel()
      .query()
      .whereIn('id', ids)
      .orderBy('id');
    if (!(await this.tablesReady())) return buildStatusRows(estimates, [], []);
    const responses = await this.responseModel()
      .query()
      .whereIn('estimateId', ids);
    const links = await this.linkModel()
      .query()
      .whereIn('estimateId', ids)
      .select('estimateId');
    return buildStatusRows(
      estimates,
      responses,
      links.map((l) => l.estimateId),
    );
  }

  getResponse(estimateId: number, trx?: Knex.Transaction) {
    return this.responseModel().query(trx).findOne({ estimateId });
  }

  /** Inserts or patches the estimate's response row. */
  async upsertResponse(
    estimateId: number,
    patch: Partial<ObEstimateResponse>,
    trx?: Knex.Transaction,
  ) {
    const existing = await this.getResponse(estimateId, trx);
    if (existing) {
      await this.responseModel().query(trx).findById(existing.id).patch(patch);
    } else {
      await this.responseModel()
        .query(trx)
        .insert({ estimateId, ...patch });
    }
  }

  /**
   * The estimate's invoice links with their lines. With `lock` (inside `trx`, after the estimate
   * row is locked) both reads are current reads (FOR UPDATE) of the latest committed rows. The
   * engine's transactions (UnitOfWork) run at READ UNCOMMITTED, so a plain read can see another
   * transaction's uncommitted links (which may still roll back); if a caller's transaction runs at
   * MySQL's default REPEATABLE READ instead, a plain read can return a snapshot older than an
   * invoice that committed while this transaction waited for the estimate lock. Either way a
   * plain read could let two invoices over-invoice one estimate.
   */
  async getLinks(
    estimateId: number,
    trx?: Knex.Transaction,
    lock = false,
  ): Promise<ObEstimateInvoice[]> {
    if (!lock) {
      return this.linkModel()
        .query(trx)
        .where({ estimateId })
        .withGraphFetched('lines')
        .orderBy('id');
    }
    const links = await this.linkModel()
      .query(trx)
      .where({ estimateId })
      .orderBy('id')
      .forUpdate();
    const lines = links.length
      ? await this.lineModel()
          .query(trx)
          .where({ estimateId })
          .orderBy('id')
          .forUpdate()
      : [];
    for (const link of links) {
      link.lines = lines.filter((l) => l.estimateInvoiceId === link.id);
    }
    return links;
  }

  getInvoiceLink(invoiceId: number, trx?: Knex.Transaction) {
    return this.linkModel()
      .query(trx)
      .findOne({ invoiceId })
      .withGraphFetched('lines');
  }

  /** Invoiced amount per estimate line index (progress links only). */
  invoicedByIndex(
    links: ObEstimateInvoice[],
    excludeInvoiceId?: number,
  ): Map<number, number> {
    const out = new Map<number, number>();
    for (const link of links) {
      if (link.invoiceId === excludeInvoiceId) continue;
      for (const line of link.lines || []) {
        out.set(
          line.estimateEntryIndex,
          fromMilli(
            toMilli(out.get(line.estimateEntryIndex) || 0) +
              toMilli(line.amount),
          ),
        );
      }
    }
    return out;
  }

  /** Per-line progress; a fully converted estimate (`full` link) counts every line as invoiced. */
  lineProgress(
    estimate: SaleEstimate,
    links: ObEstimateInvoice[],
    excludeInvoiceId?: number,
  ): LineProgress[] {
    const full = links.some(
      (l) => l.kind === 'full' && l.invoiceId !== excludeInvoiceId,
    );
    const progress = buildLineProgress(
      estimate.entries || [],
      this.invoicedByIndex(links, excludeInvoiceId),
    );
    if (!full) return progress;
    return progress.map((p) => ({ ...p, invoiced: p.base, remaining: 0 }));
  }

  /** Writes a `full` link after the upstream conversion (`from_estimate_id`). */
  async recordFullConversion(
    estimateId: number,
    invoiceId: number,
    trx: Knex.Transaction,
  ) {
    const estimate = await this.getEstimate(estimateId, trx, true);
    if (estimate.isConvertedToInvoice) {
      throw new ServiceError(ERRORS.ESTIMATE_CONVERTED);
    }
    const ready = await this.tablesReady();
    if (ready) {
      const links = await this.getLinks(estimateId, trx, true);
      if (links.length > 0) {
        throw new ServiceError(ERRORS.ESTIMATE_HAS_PROGRESS_INVOICES);
      }
    }
    await this.convertSaleEstimate.convertEstimateToInvoice(
      estimateId,
      invoiceId,
      trx,
    );
    if (ready) {
      await this.linkModel()
        .query(trx)
        .insert({ estimateId, invoiceId, kind: 'full' });
    }
  }

  /** Inserts a progress link with its lines. */
  async recordProgress(
    estimateId: number,
    invoiceId: number,
    percentage: number | null,
    lines: Array<{
      estimateEntryIndex: number;
      invoiceEntryIndex: number;
      amount: number;
    }>,
    trx: Knex.Transaction,
  ) {
    const link = await this.linkModel()
      .query(trx)
      .insert({ estimateId, invoiceId, kind: 'progress', percentage });
    // Row by row: array inserts are PostgreSQL-only in Objection.
    for (const line of lines) {
      await this.lineModel()
        .query(trx)
        .insert({ estimateInvoiceId: link.id, estimateId, invoiceId, ...line });
    }
  }

  /**
   * Re-derives the converted state from the progress links: fully invoiced -> converted (latest
   * invoice), otherwise not converted. Estimates without progress links are left alone.
   */
  async syncConversion(estimateId: number, trx: Knex.Transaction) {
    const estimate = await this.getEstimate(estimateId, trx, true);
    const links = await this.getLinks(estimateId, trx, true);
    if (links.some((l) => l.kind === 'full')) return;
    if (links.length === 0) {
      if (estimate.convertedToInvoiceId) {
        await this.unconvert(estimateId, trx);
      }
      return;
    }
    const full = isFullyInvoiced(this.lineProgress(estimate, links));
    const latest = Math.max(...links.map((l) => l.invoiceId));
    if (full && estimate.convertedToInvoiceId !== latest) {
      await this.convertSaleEstimate.convertEstimateToInvoice(
        estimateId,
        latest,
        trx,
      );
    } else if (!full && estimate.convertedToInvoiceId) {
      await this.unconvert(estimateId, trx);
    }
  }

  private unconvert(estimateId: number, trx: Knex.Transaction) {
    return this.saleEstimateModel()
      .query(trx)
      .findById(estimateId)
      .patch({ convertedToInvoiceId: null, convertedToInvoiceAt: null });
  }

  /** Sets each linked line's amount from the edited invoice (missing/zero lines are dropped). */
  async updateLineAmounts(
    link: ObEstimateInvoice,
    amounts: Map<number, number>,
    trx: Knex.Transaction,
  ) {
    for (const line of link.lines || []) {
      const amount = amounts.get(line.invoiceEntryIndex) || 0;
      if (toMilli(amount) <= 0) {
        await this.lineModel().query(trx).findById(line.id).delete();
      } else if (toMilli(amount) !== toMilli(line.amount)) {
        await this.lineModel().query(trx).findById(line.id).patch({ amount });
      }
    }
  }

  async deleteResponse(estimateId: number, trx?: Knex.Transaction) {
    await this.responseModel().query(trx).where({ estimateId }).delete();
  }

  /**
   * Removes an invoice's links (invoice deleted or voided) and reopens affected estimates. The
   * estimate rows are locked (in id order) before the link rows are deleted, the same lock order
   * as conversion, progress invoicing and invoice edits (estimate, then links), so a concurrent
   * progress invoice on the same estimate queues instead of deadlocking.
   */
  async removeInvoiceLinks(invoiceId: number, trx: Knex.Transaction) {
    if (!(await this.tablesReady())) return;
    const links = await this.linkModel().query(trx).where({ invoiceId });
    if (links.length === 0) return;
    const estimateIds = [...new Set(links.map((l) => l.estimateId))].sort(
      (a, b) => a - b,
    );
    await this.saleEstimateModel()
      .query(trx)
      .whereIn('id', estimateIds)
      .orderBy('id')
      .forUpdate();
    await this.lineModel().query(trx).where({ invoiceId }).delete();
    await this.linkModel().query(trx).where({ invoiceId }).delete();
    for (const link of links) {
      if (link.kind === 'progress') {
        await this.syncConversion(link.estimateId, trx);
      }
    }
  }

  /**
   * A1: posted invoices are voided, not deleted. A voided invoice bills nothing, so it releases
   * its estimate exactly as a delete does (the engine's delete also unlinks `convertedToInvoiceId`).
   */
  async releaseVoidedInvoice(invoiceId: number, trx: Knex.Transaction) {
    if (!(await this.tablesReady())) return;
    await this.removeInvoiceLinks(invoiceId, trx);
    await this.saleEstimateModel()
      .query(trx)
      .where({ convertedToInvoiceId: invoiceId })
      .patch({ convertedToInvoiceId: null, convertedToInvoiceAt: null });
  }
}
