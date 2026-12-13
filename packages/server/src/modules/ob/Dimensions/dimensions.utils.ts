/**
 * Evenbooks A2 (Class and Location): pure helpers shared by the GL builders,
 * the line validation subscriber and the report filter.
 * See docs/evenbooks/design/a2-class-location.md.
 */

export interface LineTrackingCategory {
  categoryId: number;
  optionId: number;
}

interface LineWithTracking {
  index?: number;
  trackingCategories?: unknown;
}

const toPositiveInt = (value: unknown): number | null => {
  const num = typeof value === 'string' ? Number(value) : value;
  return typeof num === 'number' && Number.isInteger(num) && num > 0
    ? num
    : null;
};

/**
 * Normalises the tracking assignments stored on a document line (JSON column,
 * possibly a string) to a sorted `{categoryId, optionId}` list. Invalid pairs
 * are skipped; the line validator rejects them before they are stored.
 */
export const lineTrackingCategories = (
  line?: LineWithTracking | null,
): LineTrackingCategory[] => {
  let raw = line?.trackingCategories;

  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];

  const byCategory = new Map<number, number>();

  raw.forEach((item: any) => {
    const categoryId = toPositiveInt(item?.categoryId ?? item?.category_id);
    const optionId = toPositiveInt(item?.optionId ?? item?.option_id);

    if (categoryId && optionId && !byCategory.has(categoryId)) {
      byCategory.set(categoryId, optionId);
    }
  });
  return [...byCategory.entries()]
    .sort(([a], [b]) => a - b)
    .map(([categoryId, optionId]) => ({ categoryId, optionId }));
};

/**
 * The tags every line of a document shares. Header ledger entries (A/R, A/P,
 * payment account, discount, adjustment) carry these, so a per-transaction
 * Location reaches them while a class that differs per line does not.
 */
export const commonTrackingCategories = (
  lines?: LineWithTracking[] | null,
): LineTrackingCategory[] => {
  if (!lines || lines.length === 0) return [];

  const [first, ...rest] = lines.map(lineTrackingCategories);

  return first.filter((tag) =>
    rest.every((tags) =>
      tags.some(
        (other) =>
          other.categoryId === tag.categoryId &&
          other.optionId === tag.optionId,
      ),
    ),
  );
};

/**
 * Returns the indexes of lines that break a "one option per transaction" rule
 * for the given category: every line must carry the same option, or none.
 * Returns null when the rule holds.
 */
export const findPerTransactionViolation = (
  lines: LineWithTracking[],
  categoryId: number,
): { indexes: number[]; optionIds: number[] } | null => {
  const optionIds = new Set<number>();
  const tagged: number[] = [];
  let untagged = 0;

  lines.forEach((line, position) => {
    const tag = lineTrackingCategories(line).find(
      (t) => t.categoryId === categoryId,
    );
    if (tag) {
      optionIds.add(tag.optionId);
      tagged.push(line.index ?? position + 1);
    } else {
      untagged += 1;
    }
  });
  if (optionIds.size > 1 || (optionIds.size === 1 && untagged > 0)) {
    return { indexes: tagged, optionIds: [...optionIds] };
  }
  return null;
};

// ---------------------------------------------------------------------------
// Report filter
// ---------------------------------------------------------------------------

export interface ReportDimensionFilter {
  /** Option ids; options of one category are OR'ed, categories AND'ed. */
  optionIds: number[];
  /** Categories that must NOT be assigned ("Not specified"). */
  unassignedCategoryIds: number[];
  /**
   * Distinct categories of `optionIds`, resolved in JS from the options
   * table (bound as a constant). Unset until resolved.
   */
  categoryCount?: number;
  /** Ids in `optionIds` that are not tracking options. */
  unknownOptionIds?: number[];
}

/**
 * Resolves the option -> category mapping of a filter from the options that
 * exist (`{ id, categoryId }` rows). Unknown ids are reported, never ignored.
 */
export const resolveDimensionFilter = (
  filter: ReportDimensionFilter,
  options: Array<{ id: number; categoryId: number }>,
): ReportDimensionFilter => {
  const byId = new Map(
    options.map((o) => [Number(o.id), Number(o.categoryId)]),
  );
  const unknownOptionIds = filter.optionIds.filter((id) => !byId.has(id));
  const categoryCount = new Set(
    filter.optionIds.filter((id) => byId.has(id)).map((id) => byId.get(id)),
  ).size;

  return { ...filter, categoryCount, unknownOptionIds };
};

const toIdList = (value: unknown): number[] => {
  if (value === undefined || value === null || value === '') return [];
  const values = Array.isArray(value)
    ? value
    : typeof value === 'object'
      ? Object.values(value as object)
      : String(value).split(',');

  return values.map(toPositiveInt).filter((id): id is number => id !== null);
};

const OPTION_KEYS = [
  'class_ids',
  'classIds',
  'location_ids',
  'locationIds',
  'tracking_option_ids',
  'trackingOptionIds',
];
const UNASSIGNED_KEYS = [
  'tracking_unassigned_category_ids',
  'trackingUnassignedCategoryIds',
];

/**
 * Parses the dimension filter from a raw (express) query object. Accepts
 * `key[]=1&key[]=2`, `key=1,2` and both snake and camel case.
 */
export const parseReportDimensionFilter = (
  query: Record<string, unknown> | null | undefined,
): ReportDimensionFilter | null => {
  if (!query) return null;

  const pick = (keys: string[]) =>
    [
      ...new Set(
        keys.flatMap((key) => [
          ...toIdList(query[key]),
          ...toIdList(query[`${key}[]`]),
        ]),
      ),
    ].sort((a, b) => a - b);

  const optionIds = pick(OPTION_KEYS);
  const unassignedCategoryIds = pick(UNASSIGNED_KEYS);

  if (optionIds.length === 0 && unassignedCategoryIds.length === 0) {
    return null;
  }
  return { optionIds, unassignedCategoryIds };
};

/** Whether a request URL is one of the engine's financial reports. */
export const isReportRequestUrl = (url?: string | null): boolean =>
  !!url && /^\/(api\/)?reports(\/|\?|$)/.test(url);

type Binding = number | string;

/**
 * Builds the SQL condition (and bindings) a ledger row must satisfy.
 * Identifiers are passed as `??` bindings so the tenant knex identifier
 * mapper (camelCase to UPPER_SNAKE) applies. `rowIdColumn` is the qualified
 * ledger row id column, e.g. `accounts_transactions.id`.
 */
export const ledgerRowDimensionCondition = (
  filter: ReportDimensionFilter,
  rowIdColumn: string,
): { sql: string; bindings: Binding[] } => {
  const parts: string[] = [];
  const bindings: Binding[] = [];

  if (filter.optionIds.length > 0 && filter.unknownOptionIds?.length) {
    // An unknown option id matches nothing (never "no filter").
    parts.push('1 = 0');
  } else if (filter.optionIds.length > 0) {
    const marks = filter.optionIds.map(() => '?').join(', ');

    parts.push(
      `(SELECT COUNT(DISTINCT ??) FROM ?? AS ?? WHERE ?? = ?? AND ?? IN (${marks}))`,
    );
    bindings.push(
      'dimT.categoryId',
      'accountTransactionTrackingCategories',
      'dimT',
      'dimT.accountTransactionId',
      rowIdColumn,
      'dimT.optionId',
      ...filter.optionIds,
    );
    if (filter.categoryCount !== undefined) {
      parts[parts.length - 1] += ' = ?';
      bindings.push(filter.categoryCount);
    } else {
      // Unresolved fallback: the category count comes from SQL, and every
      // id must exist or nothing matches.
      parts[parts.length - 1] +=
        ` = (SELECT COUNT(DISTINCT ??) FROM ?? AS ?? WHERE ?? IN (${marks}))` +
        ` AND (SELECT COUNT(*) FROM ?? AS ?? WHERE ?? IN (${marks})) = ?`;
      bindings.push(
        'dimO.categoryId',
        'trackingCategoryOptions',
        'dimO',
        'dimO.id',
        ...filter.optionIds,
        'trackingCategoryOptions',
        'dimE',
        'dimE.id',
        ...filter.optionIds,
        filter.optionIds.length,
      );
    }
  }
  filter.unassignedCategoryIds.forEach((categoryId) => {
    parts.push('NOT EXISTS (SELECT 1 FROM ?? AS ?? WHERE ?? = ?? AND ?? = ?)');
    bindings.push(
      'accountTransactionTrackingCategories',
      'dimU',
      'dimU.accountTransactionId',
      rowIdColumn,
      'dimU.categoryId',
      categoryId,
    );
  });
  return { sql: parts.join(' AND ') || '1 = 1', bindings };
};

/**
 * Builds the SQL condition a document (invoice, bill) must satisfy: at least
 * one of its ledger rows matches the filter. `documentIdColumn` is the
 * qualified document id column, e.g. `sales_invoices.id`.
 */
export const documentDimensionCondition = (
  filter: ReportDimensionFilter,
  referenceType: string,
  documentIdColumn: string,
): { sql: string; bindings: Binding[] } => {
  const row = ledgerRowDimensionCondition(filter, 'dimAt.id');

  return {
    sql: `EXISTS (SELECT 1 FROM ?? AS ?? WHERE ?? = ? AND ?? = ?? AND ${row.sql})`,
    bindings: [
      'accountsTransactions',
      'dimAt',
      'dimAt.referenceType',
      referenceType,
      'dimAt.referenceId',
      documentIdColumn,
      ...row.bindings,
    ],
  };
};

// ---------------------------------------------------------------------------
// P&L by dimension
// ---------------------------------------------------------------------------

export interface PnlNodeLike {
  id: string | number;
  name: string;
  nodeType?: string;
  total?: { amount?: number };
  children?: PnlNodeLike[];
}

export interface DimensionColumn {
  key: string;
  label: string;
  optionId: number | null;
}

export interface DimensionReportRow {
  id: string | number;
  name: string;
  nodeType?: string;
  depth: number;
  values: Record<string, number>;
}

const roundMoney = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Merges one engine P&L result per column into flat rows (depth-first, in
 * the order of the Total column's tree).
 */
export const mergeDimensionColumns = (
  columns: DimensionColumn[],
  results: Record<string, PnlNodeLike[]>,
  totalKey: string,
): DimensionReportRow[] => {
  const valueMaps: Record<string, Map<string, number>> = {};

  const collect = (
    nodes: PnlNodeLike[],
    map: Map<string, number>,
    parent = '',
  ) =>
    nodes.forEach((node) => {
      const key = `${parent}/${node.nodeType ?? ''}:${node.id}`;
      map.set(key, node.total?.amount ?? 0);
      collect(node.children ?? [], map, key);
    });

  Object.entries(results).forEach(([columnKey, nodes]) => {
    valueMaps[columnKey] = new Map();
    collect(nodes, valueMaps[columnKey]);
  });
  const rows: DimensionReportRow[] = [];

  const walk = (nodes: PnlNodeLike[], depth: number, parent = '') =>
    nodes.forEach((node) => {
      const key = `${parent}/${node.nodeType ?? ''}:${node.id}`;
      const values: Record<string, number> = {};

      columns.forEach((column) => {
        values[column.key] = roundMoney(valueMaps[column.key]?.get(key) ?? 0);
      });
      rows.push({
        id: node.id,
        name: node.name,
        nodeType: node.nodeType,
        depth,
        values,
      });
      walk(node.children ?? [], depth + 1, key);
    });

  walk(results[totalKey] ?? [], 0);
  return rows;
};
