/**
 * Evenbooks: sorting and per-column filters of the trips list. The list is server-paged, so both apply to every
 * matching trip before the page is cut. Deduction and billing state are computed, not stored, so this works on the
 * serialized trips. Only the columns below are accepted.
 */
import { MileageError, mileageError } from './mileage.utils';

export interface TripListRow {
  id: number;
  tripDate: string | null;
  vehicleName: string | null;
  purposeType: string;
  miles: number;
  purpose: string | null;
  customerName: string | null;
  billingStatus: string;
  deduction: number | null;
}

type Kind = 'date' | 'text' | 'choice' | 'number';

const COLUMNS = {
  date: { kind: 'date', get: (t: TripListRow) => t.tripDate },
  vehicle: { kind: 'text', get: (t: TripListRow) => t.vehicleName },
  purposeType: { kind: 'choice', get: (t: TripListRow) => t.purposeType },
  miles: { kind: 'number', get: (t: TripListRow) => t.miles },
  purpose: { kind: 'text', get: (t: TripListRow) => t.purpose },
  customer: { kind: 'text', get: (t: TripListRow) => t.customerName },
  billing: { kind: 'choice', get: (t: TripListRow) => t.billingStatus },
  deduction: { kind: 'number', get: (t: TripListRow) => t.deduction },
} satisfies Record<
  string,
  { kind: Kind; get: (t: TripListRow) => string | number | null }
>;

export type TripColumn = keyof typeof COLUMNS;
export const TRIP_COLUMNS = Object.keys(COLUMNS) as TripColumn[];

/** Sort order of the billing states: that of the words the list shows (not billable shows none). */
const BILLING_ORDER = [
  'not_billable',
  'billed',
  'no_rate',
  'not_priced',
  'unbilled',
];

export interface TripColumnFilter {
  column: TripColumn;
  value?: string;
  from?: string;
  to?: string;
}

const NUMBER = /^-?\d{1,12}(\.\d{1,4})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const invalid = () => mileageError(MileageError.TRIP_FILTER_INVALID);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The `column_filters` query text: `{"<column>": {"value"} | {"from", "to"}}`. */
export function parseTripColumnFilters(text?: string): TripColumnFilter[] {
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (!isObject(parsed)) throw invalid();
  return Object.entries(parsed).map(([name, filter]) => {
    if (!TRIP_COLUMNS.includes(name as TripColumn) || !isObject(filter)) {
      throw invalid();
    }
    const column = name as TripColumn;
    const { kind } = COLUMNS[column];
    const range = kind === 'date' || kind === 'number';
    const keys = Object.keys(filter);
    const allowed = range ? ['from', 'to'] : ['value'];
    const pattern = kind === 'date' ? DATE : kind === 'number' ? NUMBER : null;
    if (
      !keys.length ||
      keys.some((k) => {
        const v = filter[k];
        if (!allowed.includes(k) || typeof v !== 'string') return true;
        return Boolean(v && pattern && !pattern.test(v));
      })
    ) {
      throw invalid();
    }
    return { column, ...(filter as { value?: string }) };
  });
}

const matches = (t: TripListRow, f: TripColumnFilter) => {
  const { kind, get } = COLUMNS[f.column];
  const v = get(t);
  if (kind === 'text') {
    return String(v ?? '')
      .toLowerCase()
      .includes((f.value ?? '').trim().toLowerCase());
  }
  if (kind === 'choice') return !f.value || v === f.value;
  if (!f.from && !f.to) return true;
  if (v === null || v === '') return false;
  if (kind === 'date') {
    return (!f.from || v >= f.from) && (!f.to || v <= f.to);
  }
  return (
    (!f.from || Number(v) >= Number(f.from)) &&
    (!f.to || Number(v) <= Number(f.to))
  );
};

const sortValue = (t: TripListRow, column: TripColumn) =>
  column === 'billing'
    ? BILLING_ORDER.indexOf(t.billingStatus)
    : COLUMNS[column].get(t);

const compare = (a: string | number | null, b: string | number | null) => {
  if (a === null || a === '' || b === null || b === '') {
    return (
      Number(!(a === null || a === '')) - Number(!(b === null || b === ''))
    );
  }
  return typeof a === 'number'
    ? a - (b as number)
    : a.localeCompare(String(b), 'en', { sensitivity: 'base' });
};

/** The trips that match every filter, sorted; ties keep the order given (newest first). */
export function viewTrips<T extends TripListRow>(
  rows: T[],
  q: {
    filters?: TripColumnFilter[];
    sort?: TripColumn;
    direction?: 'asc' | 'desc';
  },
): T[] {
  const out = rows.filter((t) => (q.filters ?? []).every((f) => matches(t, f)));
  const { sort } = q;
  if (!sort) return out;
  const sign = q.direction === 'desc' ? -1 : 1;
  return out.sort(
    (a, b) => sign * compare(sortValue(a, sort), sortValue(b, sort)),
  );
}
