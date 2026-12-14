/**
 * Evenbooks M7.4d: the custom report builder spec. A spec is a small whitelist
 * AST: every field key comes from the source's catalogue (catalogue.ts), every
 * operator from FILTER_OPS, and values are type-checked here and bound as
 * parameters by the compiler. No client SQL ever reaches the database.
 * See docs/evenbooks/design/m7-report-builder.md.
 */

export const SPEC_VERSION = 1;

export const BUILDER_LIMITS = {
  MAX_ROWS: 50_000,
  TIMEOUT_MS: 20_000,
  MAX_GROUP_LEVELS: 2,
  MAX_PIVOT_COLUMNS: 25,
  MAX_COLUMNS: 30,
  MAX_FILTERS: 20,
  MAX_SORT: 3,
  MAX_LIST_VALUES: 500,
  MAX_TEXT: 100,
} as const;

export const REPORT_BUILDER_ERRORS = {
  REPORT_SPEC_INVALID: 'REPORT_SPEC_INVALID',
  REPORT_FIELD_UNKNOWN: 'REPORT_FIELD_UNKNOWN',
  REPORT_TOO_LARGE: 'REPORT_TOO_LARGE',
} as const;
export type ReportBuilderError = keyof typeof REPORT_BUILDER_ERRORS;

export const SOURCES = [
  'transactions',
  'customers',
  'vendors',
  'items',
] as const;
export type Source = (typeof SOURCES)[number];

export const FILTER_OPS = [
  'eq',
  'neq',
  'in',
  'contains',
  'gte',
  'lte',
  'between',
  'is_empty',
  'not_empty',
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export type FieldType = 'text' | 'date' | 'money' | 'number' | 'boolean';

/** How a filter value is checked: id lists, choices, free text, dates or numbers. */
export type FilterKind = 'ids' | 'enum' | 'text' | 'date' | 'number' | 'none';

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  filter: FilterKind;
  groupable: boolean;
  /** Aggregations allowed in subtotals and pivots. */
  aggregations: Array<'sum' | 'count'>;
  /** Choices for `enum` filters. */
  options?: Array<{ value: string; label: string }>;
  /** Custom field id (keys `cf_<id>`). */
  customFieldId?: number;
}

export type Catalogue = Map<string, FieldDef>;

export type FilterValue = string | number | Array<string | number> | null;

export interface SpecFilter {
  field: string;
  op: FilterOp;
  value?: FilterValue;
}

export interface SpecSort {
  field: string;
  direction: 'asc' | 'desc';
}

export interface SpecPivot {
  rowField: string;
  columnField: string;
  /** Money/number field summed; null with `count`. */
  measure: string | null;
  aggregate: 'sum' | 'count';
}

export interface SpecDateRange {
  /** Web period preset kept for saved reports (e.g. `this_year`); the server reads from/to. */
  preset?: string;
  from?: string;
  to?: string;
}

export interface ReportSpec {
  source: Source;
  columns: string[];
  filters: SpecFilter[];
  groupBy: string[];
  sort: SpecSort[];
  pivot: SpecPivot | null;
  /** Show data rows under groups (false = subtotals only). */
  detail: boolean;
  basis?: 'accrual' | 'cash';
  dateRange?: SpecDateRange;
  title?: string;
}

export type SpecResult =
  | { spec: ReportSpec }
  | { error: ReportBuilderError; message: string };

/** Ops each filter kind accepts. */
export const OPS_BY_KIND: Record<FilterKind, FilterOp[]> = {
  ids: ['in', 'is_empty', 'not_empty'],
  enum: ['in', 'eq', 'neq', 'is_empty', 'not_empty'],
  text: ['eq', 'neq', 'contains', 'is_empty', 'not_empty'],
  date: ['eq', 'gte', 'lte', 'between', 'is_empty', 'not_empty'],
  number: ['eq', 'neq', 'gte', 'lte', 'between', 'is_empty', 'not_empty'],
  none: [],
};

const SPEC_KEYS = new Set([
  'source',
  'columns',
  'filters',
  'groupBy',
  'sort',
  'pivot',
  'detail',
  'basis',
  'dateRange',
  'title',
]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL = /^-?\d{1,15}(\.\d{1,6})?$/;
const PRESET = /^[a-z0-9_-]{1,40}$/;
// Control characters are never part of a value a person types.
const CONTROL = /[\u0000-\u001f\u007f]/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isValidDate = (s: string) =>
  ISO_DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

class SpecFailure extends Error {
  constructor(
    public readonly error: ReportBuilderError,
    message: string,
  ) {
    super(message);
  }
}
const invalid = (message: string): never => {
  throw new SpecFailure('REPORT_SPEC_INVALID', message);
};

const fieldOf = (
  catalogue: Catalogue,
  key: unknown,
  role: string,
): FieldDef => {
  if (typeof key !== 'string' || !catalogue.has(key)) {
    throw new SpecFailure(
      'REPORT_FIELD_UNKNOWN',
      `Unknown ${role} field: ${String(key).slice(0, 60)}.`,
    );
  }
  return catalogue.get(key)!;
};

const checkText = (v: unknown): string => {
  if (typeof v !== 'string' && typeof v !== 'number') {
    return invalid('A filter value must be text.');
  }
  const s = String(v).trim();
  if (!s || s.length > BUILDER_LIMITS.MAX_TEXT || CONTROL.test(s)) {
    return invalid(
      `Filter text must be 1 to ${BUILDER_LIMITS.MAX_TEXT} characters.`,
    );
  }
  return s;
};

const checkScalar = (field: FieldDef, v: unknown): string | number => {
  switch (field.filter) {
    case 'ids': {
      const n = Number(v);
      if (!Number.isInteger(n) || n <= 0)
        invalid('Ids must be positive whole numbers.');
      return n;
    }
    case 'enum': {
      const s = checkText(v);
      if (!field.options?.some((o) => o.value === s)) {
        invalid(`"${s.slice(0, 40)}" is not a choice of ${field.label}.`);
      }
      return s;
    }
    case 'date': {
      const s = String(v ?? '');
      if (!isValidDate(s)) invalid('Dates must be YYYY-MM-DD.');
      return s;
    }
    case 'number': {
      const s = typeof v === 'number' ? String(v) : String(v ?? '').trim();
      if (!DECIMAL.test(s)) invalid('Amounts must be plain decimal numbers.');
      return s;
    }
    default:
      return checkText(v);
  }
};

const checkFilter = (catalogue: Catalogue, raw: unknown): SpecFilter => {
  if (!isObject(raw)) return invalid('Each filter must be an object.');
  const field = fieldOf(catalogue, raw.field, 'filter');
  const op = raw.op as FilterOp;
  if (!FILTER_OPS.includes(op) || !OPS_BY_KIND[field.filter].includes(op)) {
    invalid(
      `${field.label} cannot be filtered with "${String(raw.op).slice(0, 20)}".`,
    );
  }
  if (op === 'is_empty' || op === 'not_empty') return { field: field.key, op };
  if (op === 'in' || op === 'between') {
    const list = raw.value;
    if (!Array.isArray(list) || list.length === 0) {
      return invalid(`${field.label}: choose at least one value.`);
    }
    if (op === 'between' && list.length !== 2) {
      invalid(`${field.label}: a range needs a start and an end.`);
    }
    if (list.length > BUILDER_LIMITS.MAX_LIST_VALUES) {
      invalid(
        `A filter can list at most ${BUILDER_LIMITS.MAX_LIST_VALUES} values.`,
      );
    }
    return {
      field: field.key,
      op,
      value: list.map((v) => checkScalar(field, v)),
    };
  }
  if (Array.isArray(raw.value)) invalid(`${field.label}: expected one value.`);
  return { field: field.key, op, value: checkScalar(field, raw.value) };
};

const checkStringList = (v: unknown, name: string, max: number): unknown[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return invalid(`${name} must be a list.`);
  if (v.length > max) invalid(`${name} can have at most ${max} entries.`);
  return v;
};

/**
 * Validates and normalises a spec against the source catalogue. Unknown keys,
 * operators and malformed values are refused, never ignored.
 */
export const validateSpec = (
  raw: unknown,
  catalogueFor: (source: Source) => Catalogue,
): SpecResult => {
  try {
    if (!isObject(raw)) invalid('The report spec must be an object.');
    const input = raw as Record<string, unknown>;
    const extra = Object.keys(input).filter((k) => !SPEC_KEYS.has(k));
    if (extra.length) invalid(`Unknown spec key: ${extra[0].slice(0, 40)}.`);
    if (!SOURCES.includes(input.source as Source)) {
      invalid(
        'Choose a data source: transactions, customers, vendors or items.',
      );
    }
    const source = input.source as Source;
    const catalogue = catalogueFor(source);

    const columns = checkStringList(
      input.columns,
      'Columns',
      BUILDER_LIMITS.MAX_COLUMNS,
    ).map((k) => fieldOf(catalogue, k, 'column').key);
    if (new Set(columns).size !== columns.length)
      invalid('A column is listed twice.');

    const filters = checkStringList(
      input.filters,
      'Filters',
      BUILDER_LIMITS.MAX_FILTERS,
    ).map((f) => checkFilter(catalogue, f));

    const groupBy = checkStringList(
      input.groupBy,
      'Group by',
      BUILDER_LIMITS.MAX_GROUP_LEVELS,
    ).map((k) => {
      const f = fieldOf(catalogue, k, 'group by');
      if (!f.groupable) invalid(`${f.label} cannot be grouped.`);
      return f.key;
    });
    if (new Set(groupBy).size !== groupBy.length)
      invalid('A group level is listed twice.');

    const sort = checkStringList(
      input.sort,
      'Sort',
      BUILDER_LIMITS.MAX_SORT,
    ).map((s) => {
      if (!isObject(s)) return invalid('Each sort must be an object.');
      const f = fieldOf(catalogue, s.field, 'sort');
      const direction = s.direction ?? 'asc';
      if (direction !== 'asc' && direction !== 'desc')
        invalid('Sort direction is asc or desc.');
      return { field: f.key, direction: direction as 'asc' | 'desc' };
    });

    let pivot: SpecPivot | null = null;
    if (input.pivot !== undefined && input.pivot !== null) {
      if (!isObject(input.pivot)) invalid('Pivot must be an object.');
      const p = input.pivot as Record<string, unknown>;
      const row = fieldOf(catalogue, p.rowField, 'pivot row');
      const col = fieldOf(catalogue, p.columnField, 'pivot column');
      if (!row.groupable || !col.groupable)
        invalid('Pivot rows and columns must be groupable fields.');
      if (row.key === col.key) invalid('Pivot rows and columns must differ.');
      const aggregate = p.aggregate ?? 'sum';
      if (aggregate !== 'sum' && aggregate !== 'count')
        invalid('Pivot aggregate is sum or count.');
      let measure: string | null = null;
      if (aggregate === 'sum') {
        const m = fieldOf(catalogue, p.measure, 'pivot value');
        if (!m.aggregations.includes('sum'))
          invalid(`${m.label} cannot be summed.`);
        measure = m.key;
      }
      if (groupBy.length) invalid('A pivot report cannot also use Group by.');
      pivot = {
        rowField: row.key,
        columnField: col.key,
        measure,
        aggregate: aggregate as 'sum' | 'count',
      };
    }
    if (!pivot && columns.length === 0) invalid('Choose at least one column.');

    const detail = input.detail === undefined ? true : input.detail;
    if (typeof detail !== 'boolean') invalid('detail must be true or false.');

    const spec: ReportSpec = {
      source,
      columns,
      filters,
      groupBy,
      sort,
      pivot,
      detail: detail as boolean,
    };
    if (input.basis !== undefined && input.basis !== null) {
      if (input.basis !== 'accrual' && input.basis !== 'cash')
        invalid('Basis is accrual or cash.');
      spec.basis = input.basis as 'accrual' | 'cash';
    }
    if (input.dateRange !== undefined && input.dateRange !== null) {
      if (!isObject(input.dateRange)) invalid('dateRange must be an object.');
      const dr = input.dateRange as Record<string, unknown>;
      const range: SpecDateRange = {};
      for (const k of Object.keys(dr)) {
        if (!['preset', 'from', 'to'].includes(k))
          invalid(`Unknown dateRange key: ${k.slice(0, 20)}.`);
      }
      if (dr.preset !== undefined) {
        if (typeof dr.preset !== 'string' || !PRESET.test(dr.preset))
          invalid('Unknown date preset.');
        range.preset = dr.preset as string;
      }
      for (const k of ['from', 'to'] as const) {
        if (dr[k] === undefined || dr[k] === null || dr[k] === '') continue;
        if (typeof dr[k] !== 'string' || !isValidDate(dr[k] as string))
          invalid('Dates must be YYYY-MM-DD.');
        range[k] = dr[k] as string;
      }
      if (range.from && range.to && range.from > range.to)
        invalid('The start date is after the end date.');
      spec.dateRange = range;
    }
    if (input.title !== undefined && input.title !== null) {
      if (typeof input.title !== 'string') invalid('title must be text.');
      const t = (input.title as string).replace(/\s+/g, ' ').trim();
      if (t.length > 100 || CONTROL.test(t))
        invalid('The title can have at most 100 characters.');
      if (t) spec.title = t;
    }
    return { spec };
  } catch (err) {
    if (err instanceof SpecFailure)
      return { error: err.error, message: err.message };
    throw err;
  }
};
