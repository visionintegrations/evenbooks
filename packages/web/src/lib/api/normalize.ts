/**
 * Wire-format helpers for engine responses.
 *
 * The engine serialises every response in snake_case (a global interceptor) while the generated SDK types are
 * camelCase. `camelize` converts keys deeply so mappers can read one casing. Money arrives as decimal numbers;
 * `toCents` converts through the decimal string (never `x * 100`, which turns 1.005 into 100.49999…).
 */
import type { Cents } from '@/lib/money';

const camelKey = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Deep snake_case → camelCase key conversion. Arrays and primitives pass through. */
export function camelize<T = unknown>(value: unknown): T {
  if (Array.isArray(value)) return value.map((v) => camelize(v)) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[camelKey(k)] = camelize(v);
    return out as T;
  }
  return value as T;
}

/** Decimal (number or numeric string) → integer cents, half away from zero on the third decimal. */
export function toCents(value: unknown): Cents {
  if (value === null || value === undefined || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  // toFixed(6) gives a plain decimal string for every engine amount (DECIMAL(13,3)), no exponent.
  const text = Math.abs(n).toFixed(6);
  const [whole = '0', frac = ''] = text.split('.');
  let cents = Number(whole) * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2] ?? '0') >= 5) cents += 1;
  return n < 0 ? -cents : cents;
}

/** Integer cents → decimal number for a request body (two decimals are exact in JSON). */
export function centsToNumber(cents: Cents): number {
  return Number((cents / 100).toFixed(2));
}

/** Engine booleans come back as 0/1 from MySQL. */
export const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';

/** Optional engine string: null/undefined → undefined, trimmed. */
export const str = (v: unknown): string | undefined =>
  v === null || v === undefined || String(v).trim() === '' ? undefined : String(v);
