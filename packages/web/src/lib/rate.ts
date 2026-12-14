/**
 * Hourly rates (bill rate, cost rate) are DECIMAL(13,3) in the engine, so the web keeps them as integer
 * **thousandths** (`Mills`), never rounded to cents. A rate read from the engine goes back byte for byte
 * (27.385 stays 27.385). Amounts computed from a rate are cents (see `features/time/time-logic.ts`).
 */
import type { Cents } from './money';

/** A rate in thousandths of the currency unit, e.g. 27.385 → 27385. */
export type Mills = number;

/**
 * Engine decimal (number or numeric string) → thousandths, half up on the fourth decimal, exactly as the engine's
 * `rateToMilli` does. null/undefined/'' → null.
 */
export function toMills(value: unknown): Mills | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  const [whole = '0', frac = ''] = Math.abs(n).toFixed(4).split('.');
  let mills = Number(whole) * 1000 + Number(frac.slice(0, 3));
  if (Number(frac[3] ?? '0') >= 5) mills += 1;
  return n < 0 ? -mills : mills;
}

const plain = (mills: Mills, digits: 2 | 3) => {
  const abs = Math.abs(mills);
  const frac = String(abs % 1000).padStart(3, '0');
  return { whole: Math.floor(abs / 1000), frac: digits === 3 ? frac : frac.slice(0, 2), neg: mills < 0 };
};

const digitsFor = (mills: Mills): 2 | 3 => (Math.abs(mills) % 10 === 0 ? 2 : 3);

/** Thousandths → a JSON number with at most three decimals (exact for every DECIMAL(13,3) value). */
export function millsToNumber(mills: Mills): number {
  const { whole, frac, neg } = plain(mills, 3);
  return Number(`${neg ? '-' : ''}${whole}.${frac}`);
}

/** Typed rate ("27.385", "$1,250.50") → thousandths. null when blank, negative, junk or over three decimals. */
export function parseRate(input: string): Mills | null {
  const cleaned = input.trim().replace(/[$,\s]/g, '');
  const m = /^(\d*)(?:\.(\d{0,3}))?$/.exec(cleaned);
  if (!m || cleaned === '' || cleaned === '.') return null;
  return Number(m[1] || '0') * 1000 + Number(((m[2] ?? '') + '000').slice(0, 3));
}

/** Display text: two decimals, or three when the third is not zero; thousands grouped. */
export function formatRate(mills: Mills): string {
  const { whole, frac, neg } = plain(mills, digitsFor(mills));
  return `${neg ? '-' : ''}${whole.toLocaleString('en-US')}.${frac}`;
}

/** Input text for a rate field (no grouping); '' for no rate. */
export function rateInputText(mills: Mills | null | undefined): string {
  if (mills === null || mills === undefined) return '';
  const { whole, frac, neg } = plain(mills, digitsFor(mills));
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/** Cents (e.g. an item's sell price) → thousandths. */
export const centsToMills = (cents: Cents): Mills => cents * 10;
