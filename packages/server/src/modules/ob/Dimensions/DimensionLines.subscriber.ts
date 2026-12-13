import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import { CommandTrackingCategoryValidator } from '@/modules/TrackingCategories/commands/CommandTrackingCategoryValidator.service';
import { TrackingCategoryModule } from '@/modules/TrackingCategories/types/TrackingCategory.types';
import { DimensionSettingsService } from './DimensionSettings.service';
import { DIMENSION_ERRORS } from './Dimensions.constants';
import {
  findPerTransactionViolation,
  lineTrackingCategories,
} from './dimensions.utils';

interface DimensionLine {
  index?: number;
  trackingCategories?: any;
}

/**
 * Pulls the new lines (from the `*DTO` key) and the old lines (from the
 * `old*` key) out of an engine onCreating/onEditing payload.
 */
export const extractPayloadLines = (
  payload: Record<string, any>,
): { lines: DimensionLine[]; oldLines: DimensionLine[] } => {
  const keys = Object.keys(payload ?? {});
  const dtoKey = keys.find((key) => /DTO$/i.test(key));
  const oldKey = keys.find((key) => /^old[A-Z]/.test(key));
  const linesOf = (doc: any): DimensionLine[] =>
    (Array.isArray(doc?.entries) && doc.entries) ||
    (Array.isArray(doc?.categories) && doc.categories) ||
    [];

  return {
    lines: dtoKey ? linesOf(payload[dtoKey]) : [],
    oldLines: oldKey ? linesOf(payload[oldKey]) : [],
  };
};

/**
 * Evenbooks A2: validates Class/Location on document lines before the
 * document is saved. Listeners use `suppressErrors: false` so a ServiceError
 * aborts the write.
 */
@Injectable()
export class DimensionLinesSubscriber {
  constructor(
    private readonly validator: CommandTrackingCategoryValidator,
    private readonly settings: DimensionSettingsService,
  ) {}

  public async validate(
    payload: Record<string, any>,
    module: TrackingCategoryModule,
  ): Promise<void> {
    const { lines, oldLines } = extractPayloadLines(payload);
    const hasTags = lines.some(
      (line) =>
        Array.isArray(line?.trackingCategories) &&
        line.trackingCategories.length > 0,
    );
    if (!hasTags) return;

    const settings = await this.settings.getSettings();

    if (!settings.trackingCategoriesEnabled) {
      throw new ServiceError(
        DIMENSION_ERRORS.TRACKING_CATEGORIES_FEATURE_NOT_ENABLED,
        'Turn on class or location tracking first.',
      );
    }
    const previous = oldLines.flatMap(lineTrackingCategories);

    await this.validator.validateEntries(
      lines.map((line, position) => ({
        index: line.index ?? position + 1,
        trackingCategories: line.trackingCategories ?? [],
      })),
      {
        allowInactive: true,
        previousAssignments: previous.map(
          (tag) => `${tag.categoryId}:${tag.optionId}`,
        ),
        previousCategoryIds: previous.map((tag) => tag.categoryId),
        module,
      },
    );
    if (settings.locationCategoryId) {
      const violation = findPerTransactionViolation(
        lines,
        settings.locationCategoryId,
      );
      if (violation) {
        throw new ServiceError(
          DIMENSION_ERRORS.LOCATION_PER_TRANSACTION,
          'Every line of a transaction must have the same location.',
          violation,
        );
      }
    }
    if (
      settings.classCategoryId &&
      settings.classAssignment === 'per_transaction'
    ) {
      const violation = findPerTransactionViolation(
        lines,
        settings.classCategoryId,
      );
      if (violation) {
        throw new ServiceError(
          DIMENSION_ERRORS.CLASS_PER_TRANSACTION,
          'Classes are assigned to the entire transaction.',
          violation,
        );
      }
    }
  }

  @OnEvent(events.saleInvoice.onCreating, { suppressErrors: false })
  @OnEvent(events.saleInvoice.onEditing, { suppressErrors: false })
  onInvoice(payload: Record<string, any>) {
    return this.validate(payload, TrackingCategoryModule.SaleInvoices);
  }

  @OnEvent(events.saleEstimate.onCreating, { suppressErrors: false })
  @OnEvent(events.saleEstimate.onEditing, { suppressErrors: false })
  onEstimate(payload: Record<string, any>) {
    return this.validate(payload, TrackingCategoryModule.SaleEstimates);
  }

  @OnEvent(events.saleReceipt.onCreating, { suppressErrors: false })
  @OnEvent(events.saleReceipt.onEditing, { suppressErrors: false })
  onReceipt(payload: Record<string, any>) {
    return this.validate(payload, TrackingCategoryModule.SaleReceipts);
  }

  @OnEvent(events.creditNote.onCreating, { suppressErrors: false })
  @OnEvent(events.creditNote.onEditing, { suppressErrors: false })
  onCreditNote(payload: Record<string, any>) {
    return this.validate(payload, TrackingCategoryModule.CreditNotes);
  }

  @OnEvent(events.bill.onCreating, { suppressErrors: false })
  @OnEvent(events.bill.onEditing, { suppressErrors: false })
  onBill(payload: Record<string, any>) {
    return this.validate(payload, TrackingCategoryModule.Bills);
  }

  @OnEvent(events.vendorCredit.onCreating, { suppressErrors: false })
  @OnEvent(events.vendorCredit.onEditing, { suppressErrors: false })
  onVendorCredit(payload: Record<string, any>) {
    return this.validate(payload, TrackingCategoryModule.VendorCredits);
  }

  @OnEvent(events.expenses.onCreating, { suppressErrors: false })
  @OnEvent(events.expenses.onEditing, { suppressErrors: false })
  onExpense(payload: Record<string, any>) {
    return this.validate(payload, TrackingCategoryModule.Expenses);
  }
}
