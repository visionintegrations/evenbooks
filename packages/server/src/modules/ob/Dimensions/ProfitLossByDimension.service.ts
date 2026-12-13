import { Inject, Injectable, Scope } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ProfitLossSheetService } from '@/modules/FinancialStatements/modules/ProfitLossSheet/ProfitLossSheetService';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TrackingCategory } from '@/modules/TrackingCategories/models/TrackingCategory';
import { DimensionSettingsService } from './DimensionSettings.service';
import { DIMENSION_ERRORS, Dimension } from './Dimensions.constants';
import {
  DimensionColumn,
  PnlNodeLike,
  ReportDimensionFilter,
  mergeDimensionColumns,
  parseReportDimensionFilter,
} from './dimensions.utils';
import { withReportDimensionFilter } from './reportDimensionScope';

export interface ProfitLossByDimensionQuery {
  dimension?: Dimension;
  categoryId?: number;
  fromDate?: string;
  toDate?: string;
  basis?: string;
  classIds?: number[];
  locationIds?: number[];
  trackingOptionIds?: number[];
  trackingUnassignedCategoryIds?: number[];
}

export const NOT_SPECIFIED_KEY = 'not_specified';
export const TOTAL_KEY = 'total';

/**
 * Builds the per-column filters: one per option, "Not specified" and Total.
 * Options of the grouped category are removed from the base filter so the
 * column option is the only one of that category (categories AND, options OR).
 */
export const buildColumnFilters = (
  categoryId: number,
  options: Array<{ id: number; name: string }>,
  base: ReportDimensionFilter | null,
): Array<DimensionColumn & { filter: ReportDimensionFilter | null }> => {
  const optionIds = new Set(options.map((o) => o.id));
  const baseOptions = (base?.optionIds ?? []).filter(
    (id) => !optionIds.has(id),
  );
  const baseUnassigned = (base?.unassignedCategoryIds ?? []).filter(
    (id) => id !== categoryId,
  );
  const make = (
    extraOptions: number[],
    extraUnassigned: number[],
  ): ReportDimensionFilter | null => {
    const filter = {
      optionIds: [...baseOptions, ...extraOptions],
      unassignedCategoryIds: [...baseUnassigned, ...extraUnassigned],
    };
    return filter.optionIds.length || filter.unassignedCategoryIds.length
      ? filter
      : null;
  };
  return [
    ...options.map((option) => ({
      key: `option_${option.id}`,
      label: option.name,
      optionId: option.id,
      filter: make([option.id], []),
    })),
    {
      key: NOT_SPECIFIED_KEY,
      label: 'Not specified',
      optionId: null,
      filter: make([], [categoryId]),
    },
    { key: TOTAL_KEY, label: 'Total', optionId: null, filter: make([], []) },
  ];
};

/**
 * Evenbooks A2: Profit and Loss by Class / by Location. Runs the engine's
 * P&L once per column with a ledger filter and merges the rows.
 */
@Injectable({ scope: Scope.REQUEST })
export class ProfitLossByDimensionService {
  constructor(
    private readonly profitLoss: ProfitLossSheetService,
    private readonly settings: DimensionSettingsService,
    @Inject(TrackingCategory.name)
    private readonly categoryModel: TenantModelProxy<typeof TrackingCategory>,
  ) {}

  public async report(query: ProfitLossByDimensionQuery) {
    const settings = await this.settings.getSettings();
    let categoryId = query.categoryId;

    if (!categoryId) {
      if (query.dimension !== 'class' && query.dimension !== 'location') {
        throw new ServiceError(DIMENSION_ERRORS.INVALID_DIMENSION);
      }
      categoryId = await this.settings.getDimensionCategoryId(query.dimension);
    }
    const category = await this.categoryModel()
      .query()
      .findById(categoryId)
      .withGraphFetched('options');

    if (!category) {
      throw new ServiceError(DIMENSION_ERRORS.INVALID_DIMENSION);
    }
    const columns = buildColumnFilters(
      category.id,
      (category.options ?? []).map((o) => ({ id: o.id, name: o.name })),
      parseReportDimensionFilter(query as Record<string, unknown>),
    );
    const sheetQuery: any = {
      ...(query.fromDate ? { fromDate: query.fromDate } : {}),
      ...(query.toDate ? { toDate: query.toDate } : {}),
      ...(query.basis ? { basis: query.basis } : {}),
    };
    const results: Record<string, PnlNodeLike[]> = {};
    let resolvedQuery: any = null;

    // Sequential on purpose: the filter lives in the request context.
    for (const column of columns) {
      const sheet = await withReportDimensionFilter(column.filter, () =>
        this.profitLoss.profitLossSheet(sheetQuery),
      );
      results[column.key] = sheet.data as unknown as PnlNodeLike[];
      resolvedQuery = sheet.query;
    }
    const plainColumns = columns.map(({ key, label, optionId }) => ({
      key,
      label,
      optionId,
    }));
    const label =
      category.id === settings.locationCategoryId
        ? settings.locationLabel
        : category.name;

    return {
      title: `Profit and Loss by ${label}`,
      categoryId: category.id,
      columns: plainColumns,
      rows: mergeDimensionColumns(plainColumns, results, TOTAL_KEY),
      query: {
        fromDate: resolvedQuery?.fromDate,
        toDate: resolvedQuery?.toDate,
        basis: resolvedQuery?.basis,
      },
    };
  }
}
