/** Date helpers. Dates are ISO `YYYY-MM-DD` strings in forms (no time zones in accounting dates). */

export type Terms = 'due_on_receipt' | 'net_15' | 'net_30' | 'net_60';

export const TERMS_OPTIONS: { value: Terms; label: string; days: number }[] = [
  { value: 'due_on_receipt', label: 'Due on receipt', days: 0 },
  { value: 'net_15', label: 'Net 15', days: 15 },
  { value: 'net_30', label: 'Net 30', days: 30 },
  { value: 'net_60', label: 'Net 60', days: 60 },
];

export function todayIso(now: Date = new Date()): string {
  return toIso(now);
}

export function toIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function fromIso(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export function addDays(iso: string, days: number): string {
  const d = fromIso(iso);
  d.setDate(d.getDate() + days);
  return toIso(d);
}

/** Terms → due date: invoice date + term days. */
export function dueDateFor(invoiceDate: string, terms: Terms): string {
  const t = TERMS_OPTIONS.find((o) => o.value === terms);
  return addDays(invoiceDate, t?.days ?? 0);
}

/** QBO date-field keys: + / − next/previous day, T today, M/H first/last of month, Y/R first/last of year. */
export function applyDateKey(iso: string, key: string, now: Date = new Date()): string | null {
  const d = iso ? fromIso(iso) : now;
  switch (key) {
    case '+':
    case '=':
      return addDays(toIso(d), 1);
    case '-':
      return addDays(toIso(d), -1);
    case 't':
    case 'T':
      return toIso(now);
    case 'm':
    case 'M':
      return toIso(new Date(d.getFullYear(), d.getMonth(), 1));
    case 'h':
    case 'H':
      return toIso(new Date(d.getFullYear(), d.getMonth() + 1, 0));
    case 'y':
    case 'Y':
      return toIso(new Date(d.getFullYear(), 0, 1));
    case 'r':
    case 'R':
      return toIso(new Date(d.getFullYear(), 11, 31));
    default:
      return null;
  }
}

export function formatDate(iso: string): string {
  const d = fromIso(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

export function daysBetween(fromIsoDate: string, toIsoDate: string): number {
  return Math.round((fromIso(toIsoDate).getTime() - fromIso(fromIsoDate).getTime()) / 86_400_000);
}

/**
 * Local calendar date (`YYYY-MM-DD`) of a server timestamp such as `reconciledAt`. A timestamp with no
 * zone (`2026-12-13 01:30:00`, MySQL style) is UTC. Plain dates pass through unchanged.
 */
export function localDateOf(ts: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(ts)) return ts;
  const zoned = /([zZ]|[+-]\d{2}:?\d{2})$/.test(ts) ? ts : `${ts.replace(' ', 'T')}Z`;
  const d = new Date(zoned);
  return Number.isNaN(d.getTime()) ? ts.slice(0, 10) : toIso(d);
}
