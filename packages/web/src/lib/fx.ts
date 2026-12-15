/**
 * M8-FX slice 3: exact foreign → home conversion for display (design/m8-fx-multi-currency.md, rule R2).
 *
 * A rate is a decimal string (home units per one foreign unit, at most 9 decimals). Money is integer cents.
 * `homeCents` multiplies with BigInt and rounds half away from zero to the cent, the same rule the engine
 * applies, so nothing goes through a float product. The engine stays the source of truth for posted figures:
 * these values are previews on forms.
 */
import type { Cents } from './money';

/** Most decimals a rate carries (the engine's DECIMAL(19,9)). */
export const FX_RATE_SCALE = 9;

/** A decimal rate string → { units, scale } as exact integers, or null when it is not a plain positive decimal. */
export function rateParts(rate: string): { units: bigint; scale: number } | null {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(String(rate ?? '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (frac.length > FX_RATE_SCALE) return null;
  const units = BigInt(`${m[1] || '0'}${frac}`);
  return units > 0n ? { units, scale: frac.length } : null;
}

/**
 * Foreign cents × rate → home cents, rounded half away from zero (exact). null when the rate is not valid.
 * 100.00 EUR at "1.10001" → 110.00 USD (11000); 33.33 at "1.5" → 50.00 (4999.5 rounds away to 5000).
 */
export function homeCents(foreign: Cents, rate: string): Cents | null {
  const parts = rateParts(rate);
  if (!parts || !Number.isSafeInteger(foreign)) return null;
  const product = BigInt(foreign) * parts.units;
  const div = 10n ** BigInt(parts.scale);
  const neg = product < 0n;
  const abs = neg ? -product : product;
  let q = abs / div;
  if ((abs % div) * 2n >= div) q += 1n;
  return Number(neg ? -q : q);
}

/** Feed rates come back as JSON numbers: plain decimal text, cut to 9 decimals (half up), trailing zeros dropped. */
export function rateFromNumber(n: unknown): string | null {
  const v = typeof n === 'string' ? Number(n) : n;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  const text = v.toFixed(FX_RATE_SCALE).replace(/\.?0+$/, '');
  return rateParts(text) ? text : null;
}

/** A realized exchange gain (+) or loss (−) the engine reports on a saved payment, in home cents. */
export interface RealizedGainLoss {
  amount: Cents;
  currency: string;
}

/**
 * Reads `realized_gain_loss` ({ amount: "12.34" decimal string, currency_code }) from a payment response, exactly
 * (no float). Tolerant: a missing, null or malformed field gives null and the form shows no hint.
 */
export function realizedGainLossFrom(raw: unknown): RealizedGainLoss | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { amount?: unknown; currencyCode?: unknown };
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(r.amount ?? '').trim());
  if (!m || typeof r.currencyCode !== 'string' || !r.currencyCode) return null;
  const cents = Number(m[2]) * 100 + Number(((m[3] ?? '') + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return { amount: m[1] && cents ? -cents : cents, currency: r.currencyCode.toUpperCase() };
}
