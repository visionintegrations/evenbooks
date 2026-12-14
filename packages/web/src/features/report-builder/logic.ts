/**
 * M7.4d report builder: pure logic between the builder's UI state and the engine spec (columns order, filter
 * chips, group by, sort, pivot, period), plus where a report row opens.
 */
import { periodRange, PERIOD_PRESETS } from '@/features/reports/periods';
import { transactionHref } from '@/features/reports/viewer-search';
import type {
  BuilderField,
  BuilderState,
  FilterChip,
  FilterOp,
  ReportSpec,
  Source,
  SpecFilter,
} from './types';

export const MAX_GROUP_LEVELS = 2;
export const MAX_COLUMNS = 30;

export const SOURCES: Array<{ value: Source; label: string }> = [
  { value: 'transactions', label: 'Transactions' },
  { value: 'customers', label: 'Customers' },
  { value: 'vendors', label: 'Vendors' },
  { value: 'items', label: 'Products and services' },
];

const DEFAULT_COLUMNS: Record<Source, string[]> = {
  transactions: ['date', 'transaction_type', 'num', 'contact', 'memo', 'account', 'amount'],
  customers: ['display_name', 'company_name', 'email', 'phone', 'balance'],
  vendors: ['display_name', 'company_name', 'email', 'phone', 'balance'],
  items: ['name', 'sku', 'item_type', 'sell_price', 'cost_price'],
};

export function defaultState(source: Source = 'transactions'): BuilderState {
  return {
    source,
    columns: [...DEFAULT_COLUMNS[source]],
    filters: [],
    groupBy: [],
    sort: [],
    pivot: null,
    detail: true,
    basis: 'accrual',
    period: source === 'transactions' ? 'this_month' : 'all',
    from: '',
    to: '',
    title: '',
  };
}

/** Moves a column from one position to another (drag order); out-of-range moves change nothing. */
export function moveColumn(columns: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= columns.length || to >= columns.length) return columns;
  const next = [...columns];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

/** Adds a column at the end, or removes it when present (at most 30). */
export function toggleColumn(columns: string[], key: string): string[] {
  if (columns.includes(key)) return columns.filter((c) => c !== key);
  return columns.length >= MAX_COLUMNS ? columns : [...columns, key];
}

let chipSeq = 0;
export const newChipId = () => `chip-${++chipSeq}`;

/** Operators a field offers, in menu order. */
export function opsFor(field: BuilderField): FilterOp[] {
  switch (field.filterKind) {
    case 'ids':
      return ['in', 'is_empty', 'not_empty'];
    case 'enum':
      return ['in', 'eq', 'neq', 'is_empty', 'not_empty'];
    case 'text':
      return ['contains', 'eq', 'neq', 'is_empty', 'not_empty'];
    case 'date':
      return ['between', 'eq', 'gte', 'lte', 'is_empty', 'not_empty'];
    case 'number':
      return ['gte', 'lte', 'between', 'eq', 'neq', 'is_empty', 'not_empty'];
    default:
      return [];
  }
}

export const OP_LABELS: Record<FilterOp, string> = {
  eq: 'is',
  neq: 'is not',
  in: 'is any of',
  contains: 'contains',
  gte: 'at least',
  lte: 'at most',
  between: 'between',
  is_empty: 'is empty',
  not_empty: 'has a value',
};

/** True when the chip has what its operator needs. */
export function chipComplete(chip: SpecFilter): boolean {
  if (chip.op === 'is_empty' || chip.op === 'not_empty') return true;
  const v = chip.value;
  if (chip.op === 'in') return Array.isArray(v) && v.length > 0;
  if (chip.op === 'between') return Array.isArray(v) && v.length === 2 && v.every((x) => String(x) !== '');
  return v !== undefined && !Array.isArray(v) && String(v).trim() !== '';
}

/** Short chip text, e.g. "Account type is any of Income, Expenses". `names` labels ids (accounts, customers…). */
export function chipLabel(
  chip: SpecFilter,
  fields: BuilderField[],
  names: Record<string, string> = {},
): string {
  const field = fields.find((f) => f.key === chip.field);
  const label = field?.label ?? chip.field;
  const show = (v: string | number | undefined) =>
    field?.options?.find((o) => o.value === String(v))?.label ??
    names[`${chip.field}:${v}`] ??
    String(v ?? '');
  const op = OP_LABELS[chip.op];
  if (chip.op === 'is_empty' || chip.op === 'not_empty') return `${label} ${op}`;
  if (Array.isArray(chip.value)) {
    if (chip.op === 'between') return `${label} ${op} ${show(chip.value[0])} and ${show(chip.value[1])}`;
    const shown = chip.value.slice(0, 3).map(show).join(', ');
    return `${label} ${op} ${shown}${chip.value.length > 3 ? ` +${chip.value.length - 3}` : ''}`;
  }
  return chip.op === 'contains'
    ? `${label} ${op} “${chip.value ?? ''}”`
    : `${label} ${op} ${show(chip.value ?? '')}`;
}

/** The engine spec for the UI state. Incomplete chips are left out; the period resolves to from/to. */
export function stateToSpec(state: BuilderState, today: string, fiscalStartMonth: number): ReportSpec {
  const spec: ReportSpec = {
    source: state.source,
    columns: state.pivot ? [] : state.columns,
    filters: state.filters
      .filter(chipComplete)
      .map(({ field, op, value }) =>
        op === 'is_empty' || op === 'not_empty' ? { field, op } : { field, op, value },
      ),
    groupBy: state.pivot ? [] : state.groupBy.slice(0, MAX_GROUP_LEVELS),
    sort: state.sort,
    pivot: state.pivot,
    detail: state.detail,
  };
  if (state.title.trim()) spec.title = state.title.trim();
  if (state.source === 'transactions') {
    spec.basis = state.basis;
    if (state.period === 'custom') {
      spec.dateRange = {
        preset: 'custom',
        ...(state.from ? { from: state.from } : {}),
        ...(state.to ? { to: state.to } : {}),
      };
    } else {
      const range = periodRange(state.period, today, fiscalStartMonth);
      spec.dateRange = {
        preset: state.period,
        ...(range?.from ? { from: range.from } : {}),
        ...(range?.to ? { to: range.to } : {}),
      };
    }
  }
  return spec;
}

/** The UI state of a saved spec (a known preset is recomputed for today when the report runs). */
export function specToState(spec: ReportSpec): BuilderState {
  const base = defaultState(spec.source);
  const preset = spec.dateRange?.preset;
  const known = preset && PERIOD_PRESETS.some((p) => p.value === preset);
  return {
    ...base,
    columns: spec.columns.length ? [...spec.columns] : base.columns,
    filters: spec.filters.map((f) => ({ ...f, id: newChipId() }) as FilterChip),
    groupBy: [...spec.groupBy],
    sort: [...spec.sort],
    pivot: spec.pivot ?? null,
    detail: spec.detail ?? true,
    basis: spec.basis ?? 'accrual',
    period:
      known && preset !== 'custom'
        ? preset
        : spec.dateRange?.from || spec.dateRange?.to
          ? 'custom'
          : base.period,
    from: spec.dateRange?.from ?? '',
    to: spec.dateRange?.to ?? '',
    title: spec.title ?? '',
  };
}

/** Group-by levels: set level `i` (0 or 1) to a field, or clear it (clearing level 0 clears both). */
export function setGroupLevel(groupBy: string[], level: number, key: string | null): string[] {
  const next = groupBy.slice(0, MAX_GROUP_LEVELS);
  if (!key) return level === 0 ? [] : next.slice(0, 1);
  if (level === 1 && !next[0]) return [key];
  next[level] = key;
  return next.filter((k, i) => next.indexOf(k) === i).slice(0, MAX_GROUP_LEVELS);
}

/** Where a builder row opens: the transaction's form, or the customer/vendor page. */
export function builderRowHref(link: { referenceType: string; referenceId: string }): string | null {
  const id = encodeURIComponent(link.referenceId);
  if (link.referenceType === 'Customer') return `/customers/${id}`;
  if (link.referenceType === 'Vendor') return `/vendors/${id}`;
  return transactionHref(link);
}
