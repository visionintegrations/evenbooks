import { AsyncLocalStorage } from 'node:async_hooks';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { sumBy } from 'lodash';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { CreateSaleInvoice } from '@/modules/SaleInvoices/commands/CreateSaleInvoice.service';
import { CreateSaleInvoiceDto } from '@/modules/SaleInvoices/dtos/SaleInvoice.dto';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { ServiceError } from '@/modules/Items/ServiceError';
import { DiscountType } from '@/common/types/Discount';
import { EstimateLinksService } from './EstimateLinks.service';
import { ExchangeRateResolver } from '../Fx/ExchangeRateResolver.service';
import { isHomeRate, normalizeRateInput } from '../Fx/fx-money';
import { fxError } from '../Fx/fx.errors';
import { PrimaryDimensionsService } from '../PrimaryDimensions/PrimaryDimensions.service';
import { CreateProgressInvoiceDto } from './dtos/Estimates.dto';
import {
  computeProgressAmounts,
  DocumentAmounts,
  ERRORS,
  fromMilli,
  isFullyInvoiced,
  LineProgress,
  prorateDocumentAmount,
  ProgressRuleError,
  sameDocumentAmounts,
  toMilli,
} from './Estimates.utils';

/** What the invoice's `onCreated` subscriber must link (set around the engine create). */
export interface PendingProgressInvoice {
  estimateId: number;
  percentage: number | null;
  /** invoice entry index -> { estimate entry index, amount } */
  lines: Array<{
    estimateEntryIndex: number;
    invoiceEntryIndex: number;
    amount: number;
  }>;
  /** Document discount/adjustment put on the invoice DTO (re-checked under the estimate lock). */
  documentAmounts?: DocumentAmounts;
  consumed: boolean;
}

export const pendingProgressStore =
  new AsyncLocalStorage<PendingProgressInvoice>();

const asServiceError = (e: unknown) =>
  e instanceof ProgressRuleError
    ? new ServiceError(e.errorType, e.errorType, e.payload)
    : e;

/**
 * Evenbooks B2 (S3): creates an invoice for a percentage, per-line amounts or the remainder of
 * an estimate. The invoice is an ordinary engine invoice; links are written in its create trx.
 */
@Injectable()
export class ProgressInvoicingService {
  constructor(
    private readonly links: EstimateLinksService,
    private readonly createSaleInvoice: CreateSaleInvoice,

    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,

    private readonly primaryDimensions: PrimaryDimensionsService,

    private readonly rates: ExchangeRateResolver,
  ) {}

  /**
   * Evenbooks M8-FX R15/R13: the invoice rate is resolved at the invoice date
   * (an entered rate wins), not copied from the estimate.
   */
  async invoiceExchangeRate(
    estimate: { currencyCode?: string; exchangeRate?: number },
    dto: { invoiceDate: string; exchangeRate?: unknown },
  ): Promise<number> {
    const entered =
      dto.exchangeRate === undefined ||
      dto.exchangeRate === null ||
      dto.exchangeRate === ''
        ? null
        : normalizeRateInput(dto.exchangeRate);
    if (
      entered === null &&
      dto.exchangeRate != null &&
      dto.exchangeRate !== ''
    ) {
      throw fxError(
        'INVALID_EXCHANGE_RATE',
        'Enter an exchange rate greater than 0 with at most 9 decimals.',
      );
    }
    const base = await this.rates.baseCurrency();
    const home = !estimate.currencyCode || estimate.currencyCode === base;
    if (home) {
      // A home-currency invoice is always at 1; another entered rate is refused.
      if (entered !== null && !isHomeRate(entered)) {
        throw fxError(
          'INVALID_EXCHANGE_RATE',
          'A home-currency invoice is always at exchange rate 1.',
          { currencyCode: estimate.currencyCode ?? base },
        );
      }
      return 1;
    }
    if (entered !== null) return Number(entered);
    return Number(
      await this.rates.resolve(estimate.currencyCode, dto.invoiceDate),
    );
  }

  async createProgressInvoice(
    estimateId: number,
    dto: CreateProgressInvoiceDto,
  ) {
    const estimate = await this.links.getEstimate(estimateId);
    if (estimate.isConvertedToInvoice) {
      throw new ServiceError(ERRORS.ESTIMATE_CONVERTED);
    }
    const response = await this.links.getResponse(estimateId);
    if (response?.closedAt) throw new ServiceError(ERRORS.ESTIMATE_CLOSED);

    const links = await this.links.getLinks(estimateId);
    const progress = this.links.lineProgress(estimate, links);

    let amounts: Map<number, number>;
    try {
      amounts = computeProgressAmounts(progress, {
        mode: dto.mode,
        percentage: dto.percentage,
        lines: dto.lines,
      });
    } catch (e) {
      throw asServiceError(e);
    }
    const byIndex = new Map(estimate.entries.map((e) => [e.index, e]));
    const progressByIndex = new Map(progress.map((p) => [p.index, p]));

    const entries: any[] = [];
    const pendingLines: PendingProgressInvoice['lines'] = [];
    for (const [estimateIndex, amount] of amounts) {
      const entry = byIndex.get(estimateIndex);
      const p = progressByIndex.get(estimateIndex);
      const invoiceIndex = entries.length + 1;
      const whole =
        toMilli(p.invoiced) === 0 && toMilli(amount) === toMilli(p.base);
      if (whole) {
        entries.push({
          index: invoiceIndex,
          itemId: entry.itemId,
          description: entry.description,
          quantity: entry.quantity,
          rate: entry.rate,
          discount: entry.discount,
          discountType: entry.discountType,
          taxRateId: entry.taxRateId,
          warehouseId: entry.warehouseId,
          ...(entry.itemId ? {} : { sellAccountId: entry.sellAccountId }),
        });
      } else {
        if (entry.item?.type === 'inventory') {
          throw new ServiceError(ERRORS.PROGRESS_INVOICE_INVENTORY_PARTIAL);
        }
        entries.push({
          index: invoiceIndex,
          itemId: entry.itemId,
          description: entry.description,
          quantity: 1,
          rate: amount,
          taxRateId: entry.taxRateId,
          warehouseId: entry.warehouseId,
          ...(entry.itemId ? {} : { sellAccountId: entry.sellAccountId }),
        });
      }
      pendingLines.push({
        estimateEntryIndex: estimateIndex,
        invoiceEntryIndex: invoiceIndex,
        amount,
      });
    }

    const docAmounts = await this.documentAmounts(
      estimate,
      links.filter((l) => l.kind === 'progress').map((l) => l.invoiceId),
      progress,
      amounts,
    );

    const invoiceDTO = {
      customerId: estimate.customerId,
      invoiceDate: dto.invoiceDate,
      dueDate: dto.dueDate,
      invoiceNo: dto.invoiceNo,
      referenceNo: dto.referenceNo ?? estimate.reference,
      delivered: dto.delivered ?? true,
      invoiceMessage: dto.invoiceMessage,
      exchangeRate: await this.invoiceExchangeRate(estimate as any, dto),
      branchId: estimate.branchId,
      warehouseId: estimate.warehouseId,
      entries,
      ...docAmounts,
    } as unknown as CreateSaleInvoiceDto;
    // Branches/warehouses on: an estimate without them takes the primary ones (the engine requires them).
    await this.primaryDimensions.fillDocument(invoiceDTO, { warehouse: true });

    const pending: PendingProgressInvoice = {
      estimateId,
      percentage: dto.mode === 'percentage' ? Number(dto.percentage) : null,
      lines: pendingLines,
      documentAmounts: docAmounts,
      consumed: false,
    };
    const invoice = await pendingProgressStore.run(pending, () =>
      this.createSaleInvoice.createSaleInvoice(invoiceDTO),
    );
    return { invoiceId: invoice.id, estimateId };
  }

  /**
   * Estimate-level discount and adjustment for this progress invoice. Pass `trx` (with the
   * estimate row locked) for the authoritative value; without it the result is a pre-lock estimate.
   */
  private async documentAmounts(
    estimate: {
      discount: number;
      discountType: DiscountType;
      adjustment: number;
    },
    priorInvoiceIds: number[],
    progress: LineProgress[],
    amounts: Map<number, number>,
    trx?: Knex.Transaction,
  ): Promise<DocumentAmounts> {
    const completes = isFullyInvoiced(progress, amounts);
    const baseTotal = fromMilli(sumBy(progress, (p) => toMilli(p.base)));
    const nowBase = fromMilli(sumBy([...amounts.values()], (a) => toMilli(a)));
    const prior = priorInvoiceIds.length
      ? await this.saleInvoiceModel()
          .query(trx)
          .whereIn('id', priorInvoiceIds)
          .select('discount', 'discountType', 'adjustment')
      : [];
    const out: DocumentAmounts = {};

    if (Number(estimate.discount)) {
      if (estimate.discountType === DiscountType.Percentage) {
        out.discount = Number(estimate.discount);
        out.discountType = DiscountType.Percentage;
      } else {
        const applied = fromMilli(
          sumBy(prior, (i) =>
            i.discountType === DiscountType.Amount ? toMilli(i.discount) : 0,
          ),
        );
        out.discount = prorateDocumentAmount(
          estimate.discount,
          applied,
          nowBase,
          baseTotal,
          completes,
        );
        out.discountType = DiscountType.Amount;
      }
    }
    if (Number(estimate.adjustment)) {
      const applied = fromMilli(sumBy(prior, (i) => toMilli(i.adjustment)));
      out.adjustment = prorateDocumentAmount(
        estimate.adjustment,
        applied,
        nowBase,
        baseTotal,
        completes,
      );
    }
    return out;
  }

  /**
   * Called from the invoice's `onCreating` event, inside its transaction but before the engine
   * writes the invoice: locks the estimate row and re-checks over-invoicing. Taking the lock
   * first serializes concurrent progress invoices of one estimate. Taking it later (from
   * `onCreated`) deadlocks, because the engine's GL and contact-balance writes run in parallel
   * listeners of the same event and hold their locks while waiting for the estimate.
   *
   * The document discount and adjustment shares are recomputed here, after the lock, from the
   * current links and prior invoices. The engine builds the invoice model from the DTO before
   * its transaction starts, so a share that differs from the one on the DTO (another invoice of
   * this estimate committed or was edited in between) cannot be corrected in place: the create
   * is rejected with PROGRESS_INVOICE_STALE (409) and the caller retries.
   */
  async lockPendingEstimate(trx: Knex.Transaction) {
    const pending = pendingProgressStore.getStore();
    if (!pending || pending.consumed) return false;
    await this.recheckPending(pending, trx, true);
    return true;
  }

  /**
   * Called from the invoice's `onCreated` event inside its transaction: re-checks over-invoicing
   * (the estimate row is already locked by `lockPendingEstimate`), writes the links and converts
   * a fully invoiced estimate.
   */
  async linkPendingProgress(invoiceId: number, trx: Knex.Transaction) {
    const pending = pendingProgressStore.getStore();
    if (!pending || pending.consumed) return false;
    pending.consumed = true;

    await this.recheckPending(pending, trx);
    await this.links.recordProgress(
      pending.estimateId,
      invoiceId,
      pending.percentage,
      pending.lines,
      trx,
    );
    await this.links.syncConversion(pending.estimateId, trx);
    return true;
  }

  /**
   * Locks the estimate (FOR UPDATE) and fails if a pending line exceeds what remains or (with
   * `checkDocument`) the document amounts no longer match the locked state.
   */
  private async recheckPending(
    pending: PendingProgressInvoice,
    trx: Knex.Transaction,
    checkDocument = false,
  ) {
    const estimate = await this.links.getEstimate(
      pending.estimateId,
      trx,
      true,
    );
    if (estimate.isConvertedToInvoice) {
      throw new ServiceError(ERRORS.ESTIMATE_CONVERTED);
    }
    // Current read after the lock: see EstimateLinksService.getLinks.
    const links = await this.links.getLinks(pending.estimateId, trx, true);
    const progress = this.links.lineProgress(estimate, links);
    const remaining = new Map(progress.map((p) => [p.index, p.remaining]));
    for (const line of pending.lines) {
      if (
        toMilli(line.amount) > toMilli(remaining.get(line.estimateEntryIndex))
      ) {
        throw new ServiceError(
          ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING,
          ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING,
          { index: line.estimateEntryIndex },
        );
      }
    }
    if (!checkDocument) return;
    const current = await this.documentAmounts(
      estimate,
      links.filter((l) => l.kind === 'progress').map((l) => l.invoiceId),
      progress,
      new Map(pending.lines.map((l) => [l.estimateEntryIndex, l.amount])),
      trx,
    );
    if (!sameDocumentAmounts(current, pending.documentAmounts ?? {})) {
      throw new ServiceError(
        ERRORS.PROGRESS_INVOICE_STALE,
        'The estimate changed while this invoice was being created. Try again.',
        { expected: current },
        HttpStatus.CONFLICT,
      );
    }
  }

  /** Amount per entry index of an invoice DTO (index defaults to position + 1). */
  static invoiceDtoAmounts(entries: any[] = []): Map<number, number> {
    const out = new Map<number, number>();
    entries.forEach((e, i) => {
      const index = Number(e.index || i + 1);
      out.set(index, fromMilli(toMilli(ItemEntry.calcAmount(e))));
    });
    return out;
  }
}
