import { parseMoney } from './money';

/**
 * The column filters of `DataTable`. `money` values are integer cents and the bounds are typed in dollars;
 * `date` values are ISO strings, compared as calendar dates (never through `Date`, so no time-zone shift).
 */
export type FilterKind = 'text' | 'choice' | 'money' | 'number' | 'duration' | 'date';

export type ColumnFilter =
  | { kind: 'text' | 'choice'; value: string }
  | { kind: 'money' | 'number' | 'duration' | 'date'; from: string; to: string };

/** Most distinct values a column can have and still get a choice list on its own. */
const MAX_CHOICES = 8;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}($|T| )/;

/** The choice-list value that matches empty cells. */
export const BLANK_CHOICE = '__blank__';

export const isBlank = (v: unknown) => v === null || v === undefined || v === '';

/**
 * The control for a column: the declared one, else from its values. Right-aligned numbers are money (the list
 * pages' convention): a right-aligned column that is not money must declare `meta.filter`.
 */
export function inferFilterKind(
  values: unknown[],
  declared?: FilterKind | false,
  align?: string,
): FilterKind | null {
  if (declared === false) return null;
  if (declared) return declared;
  const present = values.filter((v) => !isBlank(v));
  if (!present.length) return null;
  if (present.every((v) => typeof v === 'number')) return align === 'right' ? 'money' : 'number';
  if (present.every((v) => typeof v === 'string' && ISO_DATE.test(v))) return 'date';
  const distinct = new Set(present.map(String)).size;
  return distinct <= MAX_CHOICES && distinct * 2 <= present.length ? 'choice' : 'text';
}

/**
 * A typed bound as a comparable number (cents for money, minutes for a duration typed as h:mm or decimal
 * hours), or null while it is empty or not a number.
 */
export function parseBound(kind: 'money' | 'number' | 'duration', input: string): number | null {
  const s = input.trim();
  if (!s) return null;
  if (kind === 'money') return parseMoney(s);
  const clock = kind === 'duration' ? /^(\d*):([0-5]\d)$/.exec(s) : null;
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  // In hours a comma is a decimal comma ("1,5"), never a thousands separator.
  const n = Number(kind === 'duration' ? s.replace(/^(\d*),(\d{1,2})$/, '$1.$2') : s.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  // Hours to minutes, to two places so that 0.1 is exactly 6.
  return kind === 'duration' ? Math.round(n * 6000) / 100 : n;
}

export function isFilterActive(f: ColumnFilter): boolean {
  if ('value' in f) return f.value.trim() !== '';
  if (f.kind === 'date') return Boolean(f.from || f.to);
  return parseBound(f.kind, f.from) !== null || parseBound(f.kind, f.to) !== null;
}

export function matchesFilter(f: ColumnFilter, value: unknown): boolean {
  if (!isFilterActive(f)) return true;
  if ('value' in f && f.kind === 'text')
    return String(value ?? '')
      .toLowerCase()
      .includes(f.value.trim().toLowerCase());
  if ('value' in f) return f.value === BLANK_CHOICE ? isBlank(value) : String(value ?? '') === f.value;
  if (f.kind === 'date') {
    if (typeof value !== 'string' || !value) return false;
    const day = value.slice(0, 10);
    return (!f.from || day >= f.from) && (!f.to || day <= f.to);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const from = parseBound(f.kind, f.from);
  const to = parseBound(f.kind, f.to);
  return (from === null || value >= from) && (to === null || value <= to);
}

/** An active filter in words, for the printed page. */
export function describeFilter(column: string, f: ColumnFilter): string {
  if ('value' in f) {
    if (f.kind === 'text') return `${column} contains "${f.value.trim()}"`;
    return `${column} is ${f.value === BLANK_CHOICE ? '(Blank)' : f.value}`;
  }
  const from = f.from.trim();
  const to = f.to.trim();
  return [column, from && `from ${from}`, to && `to ${to}`].filter(Boolean).join(' ');
}
