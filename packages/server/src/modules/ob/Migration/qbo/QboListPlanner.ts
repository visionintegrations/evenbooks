import { RowError } from './QboRows';
import { QboColumnSpec } from './QboColumns';
import { QboSheetRow } from './QboSheet';
import { parseScaled } from './QboTxnPlanner';
import { cellText } from './QboValues';

/**
 * Evenbooks M8 G38 slice 2: item categories and tax rates, one row per record. Both have a natural unique key
 * in the engine (category name, tax code), so re-imports match on it instead of an external id.
 * See docs/evenbooks/design/m8-g38-import.md ("Slice 2").
 */
export const LIST_RESOURCES = ['item-categories', 'tax-rates'] as const;

export type ListResource = (typeof LIST_RESOURCES)[number];

export const isListResource = (value: unknown): value is ListResource =>
  (LIST_RESOURCES as readonly unknown[]).includes(value);

export const LIST_COLUMNS: Record<ListResource, QboColumnSpec> = {
  'item-categories': {
    fields: {
      name: ['Category', 'Category name', 'Product category', 'Name'],
      description: ['Description'],
    },
    required: ['name'],
    contentFields: ['name', 'description'],
  },
  'tax-rates': {
    fields: {
      name: ['Tax rate name', 'Tax name', 'Name'],
      code: ['Code', 'Tax code', 'Tax rate code'],
      rate: ['Rate', 'Rate (%)', 'Rate %', 'Tax rate', 'Percent'],
      description: ['Description'],
    },
    required: ['name', 'rate'],
    contentFields: ['name', 'code', 'description'],
  },
};

/** Tax rate percentages are read to 4 decimals (8.875% = 88750 units). */
export const RATE_SCALE = 4;
const RATE_MAX = 100 * 10 ** RATE_SCALE;

export interface ListIndex {
  categories: Array<{ id: number; name: string; description?: string | null }>;
  taxRates: Array<{
    id: number;
    code: string;
    name: string;
    rate: number;
    description?: string | null;
  }>;
}

export interface ListPlannedRow {
  row: number;
  rows: number[];
  key: string;
  action: 'create' | 'update' | 'match' | null;
  entityId?: number;
  errors: RowError[];
  warnings: string[];
  data: Record<string, unknown>;
  /** The engine create/edit body (absent for errors and matches). */
  dto?: Record<string, unknown>;
}

const lower = (s: string) => s.trim().toLowerCase();
const err = (code: string, message: string, field?: string): RowError => ({
  code,
  message,
  ...(field ? { field } : {}),
});

/** Lookups built once per file (name / code, lower-cased; first one wins as before). */
interface Lookups {
  category: Map<string, ListIndex['categories'][number]>;
  taxByCode: Map<string, ListIndex['taxRates'][number]>;
  taxByName: Map<string, ListIndex['taxRates'][number]>;
}

function lookups(index: ListIndex): Lookups {
  const first = <T>(list: T[], key: (t: T) => string) => {
    const m = new Map<string, T>();
    for (const t of list) if (!m.has(lower(key(t)))) m.set(lower(key(t)), t);
    return m;
  };
  return {
    category: first(index.categories, (c) => c.name),
    taxByCode: first(index.taxRates, (t) => String(t.code ?? '')),
    taxByName: first(index.taxRates, (t) => String(t.name ?? '')),
  };
}

function planCategory(
  r: QboSheetRow,
  look: Lookups,
): Omit<ListPlannedRow, 'row' | 'rows' | 'warnings'> {
  const name = cellText(r.cells.name);
  const description = cellText(r.cells.description);
  const errors: RowError[] = [];
  if (!name)
    errors.push(err('NAME_REQUIRED', 'The category name is empty.', 'name'));
  const existing = look.category.get(lower(name));
  const dto = { name, ...(description ? { description } : {}) };
  // A blank description keeps the existing one: the row is a match, nothing is written.
  const same =
    existing && (!description || (existing.description || '') === description);
  return {
    key: name,
    action: errors.length
      ? null
      : existing
        ? same
          ? 'match'
          : 'update'
        : 'create',
    ...(existing ? { entityId: existing.id } : {}),
    errors,
    data: { name, ...(description ? { description } : {}) },
    ...(errors.length || same ? {} : { dto }),
  };
}

function planTaxRate(
  r: QboSheetRow,
  look: Lookups,
): Omit<ListPlannedRow, 'row' | 'rows' | 'warnings'> {
  const name = cellText(r.cells.name);
  const code = cellText(r.cells.code) || name;
  const description = cellText(r.cells.description);
  const errors: RowError[] = [];
  if (!name)
    errors.push(err('NAME_REQUIRED', 'The tax rate name is empty.', 'name'));
  const rateText = cellText(r.cells.rate).replace(/%$/, '').trim();
  const units = parseScaled(rateText, RATE_SCALE);
  if (typeof units !== 'number' || units < 0 || units > RATE_MAX) {
    errors.push(
      err(
        'RATE_INVALID',
        `Rate "${cellText(r.cells.rate)}" must be a percentage from 0 to 100 with at most ${RATE_SCALE} decimals.`,
        'rate',
      ),
    );
  }
  const existing =
    look.taxByCode.get(lower(code)) ?? look.taxByName.get(lower(name));
  const rate = typeof units === 'number' ? units / 10 ** RATE_SCALE : null;
  if (
    existing &&
    typeof units === 'number' &&
    Math.round(Number(existing.rate) * 10 ** RATE_SCALE) !== units
  ) {
    errors.push(
      err(
        'TAX_RATE_DIFFERS',
        `Tax rate "${existing.name}" already exists at ${Number(existing.rate)}%; change a rate in use from Settings, not by import.`,
        'rate',
      ),
    );
  }
  return {
    key: existing ? existing.code : code,
    action: errors.length ? null : existing ? 'match' : 'create',
    ...(existing ? { entityId: existing.id } : {}),
    errors,
    data: { name, code, rate },
    ...(errors.length || existing
      ? {}
      : {
          dto: {
            name,
            code,
            rate,
            active: true,
            ...(description ? { description } : {}),
          },
        }),
  };
}

/** Plans every row; two rows with the same key in one file are an error on the second. */
export function planListRows(
  resource: ListResource,
  rows: QboSheetRow[],
  index: ListIndex,
): ListPlannedRow[] {
  const seen = new Set<string>();
  const look = lookups(index);
  return rows.map((r) => {
    const p =
      resource === 'item-categories'
        ? planCategory(r, look)
        : planTaxRate(r, look);
    const k = lower(p.key);
    if (k && seen.has(k)) {
      p.errors.push(
        err(
          'DUPLICATE_KEY',
          `Row ${r.row}: "${p.key}" appears earlier in this file.`,
        ),
      );
      p.action = null;
      delete p.dto;
    }
    if (k) seen.add(k);
    return { row: r.row, rows: [r.row], warnings: [], ...p };
  });
}
