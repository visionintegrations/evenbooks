import { ClsServiceManager, CLS_REQ } from 'nestjs-cls';
import type { Model } from 'objection';
import { BaseQueryBuilder } from '@/models/Model';
import {
  ReportDimensionFilter,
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

const getCls = () => {
  try {
    const cls = ClsServiceManager.getClsService();
    return cls?.isActive() ? cls : null;
  } catch {
    return null;
  }
};

/** Resolves the dimension filter of the current request, if any. */
export const currentReportDimensionFilter =
  (): ReportDimensionFilter | null => {
    const cls = getCls();
    if (!cls) return null;

    const explicit = cls.get(OB_DIMENSION_FILTER_KEY);
    if (explicit !== undefined) return explicit ?? null;

    const req = cls.get(CLS_REQ);
    const url: string | undefined = req?.originalUrl ?? req?.url;

    if (req?.method !== 'GET' || !isReportRequestUrl(url)) return null;
    return parseReportDimensionFilter(req?.query);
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
 * Registers the filter on a query builder. Runs on the knex builder at build
 * time, at most once per knex builder (clones copy build callbacks).
 */
const registerScope = (query: any, condition: ConditionBuilder) => {
  const applied = new WeakSet<object>();

  query.onBuildKnex((knexBuilder: any, builder: any) => {
    if (!builder.isFind() || applied.has(knexBuilder)) return;
    const filter = currentReportDimensionFilter();
    if (!filter) return;

    applied.add(knexBuilder);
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
