import { ClsServiceManager, CLS_REQ } from 'nestjs-cls';
import type { Model } from 'objection';
import { BaseQueryBuilder } from '@/models/Model';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  ReportDimensionFilter,
  resolveDimensionFilter,
  documentDimensionCondition,
  isReportRequestUrl,
  ledgerRowDimensionCondition,
  parseReportDimensionFilter,
} from './dimensions.utils';

/**
 * Evenbooks A2: report filters by Class/Location (tracking categories).
 *
 * The filter is resolved from the current request (nestjs-cls):
 * - an explicit filter set by Evenbooks code (P&L by dimension) wins;
 * - otherwise, on `/api/reports/*` requests, from the raw query string.
 *
 * Models opt in with `static QueryBuilder = LedgerDimensionQueryBuilder` (or
 * `documentDimensionQueryBuilder(...)`) so every report built on the ledger is
 * filtered without editing each report. Only SELECT queries are touched.
 */
export const OB_DIMENSION_FILTER_KEY = 'ob.dimensionFilter';
const RESOLVED_KEY_PREFIX = 'ob.dimensionResolved:';

export const DIMENSION_FILTER_ERRORS = {
  TRACKING_OPTION_NOT_FOUND: 'TRACKING_OPTION_NOT_FOUND',
} as const;

const resolvedKey = (filter: ReportDimensionFilter) =>
  RESOLVED_KEY_PREFIX + filter.optionIds.join(',');

const getCls = () => {
  try {
    const cls = ClsServiceManager.getClsService();
    return cls?.isActive() ? cls : null;
  } catch {
    return null;
  }
};

/** Resolves the dimension filter of the current request, if any. */
const rawReportDimensionFilter = (
  cls: ReturnType<typeof getCls>,
): ReportDimensionFilter | null => {
  if (!cls) return null;

  const explicit = cls.get(OB_DIMENSION_FILTER_KEY);
  if (explicit !== undefined) return explicit ?? null;

  const req = cls.get(CLS_REQ);
  const url: string | undefined = req?.originalUrl ?? req?.url;

  if (req?.method !== 'GET' || !isReportRequestUrl(url)) return null;
  return parseReportDimensionFilter(req?.query);
};

/**
 * Resolves the dimension filter of the current request, if any, merged with
 * its option -> category resolution once `ensureDimensionFilterResolved`
 * has run for it.
 */
export const currentReportDimensionFilter =
  (): ReportDimensionFilter | null => {
    const cls = getCls();
    const filter = rawReportDimensionFilter(cls);
    if (!filter || filter.categoryCount !== undefined) return filter;
    if (filter.optionIds.length === 0) return filter;

    return cls.get(resolvedKey(filter)) ?? filter;
  };

/**
 * Looks up the options of the current filter (once per request and id set)
 * and rejects unknown ids with a 400 instead of silently widening the report.
 * `lookup` returns `{ id, categoryId }` rows for the given ids.
 */
export const ensureDimensionFilterResolved = async (
  lookup: (ids: number[]) => Promise<Array<{ id: number; categoryId: number }>>,
): Promise<void> => {
  const cls = getCls();
  const filter = rawReportDimensionFilter(cls);
  if (!filter || filter.optionIds.length === 0) return;
  if (filter.categoryCount !== undefined) return;

  const key = resolvedKey(filter);
  let resolved: ReportDimensionFilter | undefined = cls.get(key);

  if (!resolved) {
    resolved = resolveDimensionFilter(filter, await lookup(filter.optionIds));
    cls.set(key, resolved);
  }
  if (resolved.unknownOptionIds?.length) {
    throw new ServiceError(
      DIMENSION_FILTER_ERRORS.TRACKING_OPTION_NOT_FOUND,
      'Unknown class, location or tracking option id.',
      { optionIds: resolved.unknownOptionIds },
    );
  }
};

/**
 * Runs `fn` with an explicit dimension filter (null = no filter), restoring
 * the previous value afterwards. Callers run columns sequentially.
 */
export const withReportDimensionFilter = async <T>(
  filter: ReportDimensionFilter | null,
  fn: () => Promise<T>,
): Promise<T> => {
  const cls = getCls();
  if (!cls) throw new Error('No active request context for report filter.');

  const previous = cls.get(OB_DIMENSION_FILTER_KEY);
  cls.set(OB_DIMENSION_FILTER_KEY, filter);
  try {
    return await fn();
  } finally {
    cls.set(OB_DIMENSION_FILTER_KEY, previous);
  }
};

const tableRef = (builder: any): string =>
  builder.tableRefFor?.(builder.modelClass()) ?? builder.modelClass().tableName;

type ConditionBuilder = (
  filter: ReportDimensionFilter,
  idColumn: string,
) => { sql: string; bindings: Array<number | string> };

/**
 * Knex builders that already carry the condition. Module-wide, so a clone
 * (which copies the build callbacks of the original) applies it once.
 */
const appliedKnexBuilders = new WeakSet<object>();

const lookupOptions = (builder: any) => async (ids: number[]) =>
  builder
    .knex()('trackingCategoryOptions')
    .select('id', 'categoryId')
    .whereIn('id', ids);

/**
 * Registers the filter on a query builder: resolves the options before the
 * query runs (async), then adds the condition on the knex builder at build
 * time, at most once per knex builder.
 */
const registerScope = (query: any, condition: ConditionBuilder) => {
  query.runBefore(async (result: unknown, builder: any) => {
    if (builder.isFind()) {
      await ensureDimensionFilterResolved(lookupOptions(builder));
    }
    return result;
  });
  query.onBuildKnex((knexBuilder: any, builder: any) => {
    if (!builder.isFind() || appliedKnexBuilders.has(knexBuilder)) return;
    const filter = currentReportDimensionFilter();
    if (!filter) return;

    appliedKnexBuilders.add(knexBuilder);
    const { sql, bindings } = condition(filter, `${tableRef(builder)}.id`);
    knexBuilder.whereRaw(sql, bindings);
  });
};

/**
 * Query builder for `accounts_transactions`: report requests filter ledger
 * rows by Class/Location. Read-only queries only.
 */
export class LedgerDimensionQueryBuilder<
  M extends Model,
  R = M[],
> extends BaseQueryBuilder<M, R> {
  constructor(modelClass?: any) {
    // @ts-expect-error Objection's typings omit the model class argument.
    super(modelClass);
    registerScope(this, ledgerRowDimensionCondition);
  }
}

/** Query builder for documents (A/R and A/P aging): any ledger row matches. */
export const documentDimensionQueryBuilder = (referenceType: string) =>
  class DocumentDimensionQueryBuilder<
    M extends Model,
    R = M[],
  > extends BaseQueryBuilder<M, R> {
    constructor(modelClass?: any) {
      // @ts-expect-error Objection's typings omit the model class argument.
      super(modelClass);
      registerScope(this, (filter, idColumn) =>
        documentDimensionCondition(filter, referenceType, idColumn),
      );
    }
  };
