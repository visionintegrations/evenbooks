/**
 * M8-FX slice 3: exact foreign → home conversion for display (design/m8-fx-multi-currency.md, rule R2).
 *
 * A rate is a decimal string (home units per one foreign unit, at most 9 decimals). Money is integer cents.
 * `homeCents` multiplies with BigInt and rounds half away from zero to the cent, the same rule the engine
 * applies, so nothing goes through a float product. The engine stays the source of truth for posted figures:
 * these values are previews on forms.
 */
import { formatMoney, type Cents } from './money';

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

/**
 * A stored rate (the engine's DECIMAL(19,9) comes back as "1.100000000") → its canonical decimal string ("1.1";
 * "2.000000000" → "2"; "0012.50" → "12.5"), by string work only, so no digit is ever lost to a float. A JSON number
 * (older builds) goes through `rateFromNumber`. null when it is not a plain decimal.
 */
export function canonicalRate(raw: unknown): string | null {
  if (typeof raw === 'number') return rateFromNumber(raw);
  const m = /^(\d*)(?:\.(\d*))?$/.exec(String(raw ?? '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  const int = (m[1] ?? '').replace(/^0+/, '') || '0';
  const frac = (m[2] ?? '').replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int;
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

/**
 * fx-3b: the gain/loss line under a foreign payment. `saved` = what the payment posted; else what it would post.
 * null = none ("No exchange gain or loss …").
 */
export function gainLossText(gl: RealizedGainLoss | null, saved = false): string {
  if (!gl || !gl.amount)
    return saved ? 'No exchange gain or loss posted.' : 'No exchange gain or loss on this payment.';
  const kind = gl.amount > 0 ? 'gain' : 'loss';
  const amount = moneyIn(Math.abs(gl.amount), gl.currency);
  return saved ? `Realized exchange ${kind}: ${amount}` : `Exchange ${kind} on this payment: ${amount}`;
}

/**
 * Money in its own currency for display ("€400.00"). No code: the default formatting, as before multi-currency.
 * A code Intl doesn't know shows as "400.00 XYZ".
 */
export function moneyIn(cents: Cents, currency?: string | null): string {
  if (!currency) return formatMoney(cents, { symbol: true });
  try {
    return formatMoney(cents, { symbol: true, currency });
  } catch {
    return `${formatMoney(cents)} ${currency}`;
  }
}

/** Amounts added up per currency (codes compared in upper case), in first-seen order. Never mixes currencies. */
export function totalsByCurrency(
  items: readonly { currency: string; amount: Cents }[],
): { currency: string; amount: Cents }[] {
  const out = new Map<string, Cents>();
  for (const { currency, amount } of items) {
    const code = currency.toUpperCase();
    out.set(code, (out.get(code) ?? 0) + amount);
  }
  return [...out].map(([currency, amount]) => ({ currency, amount }));
}

/** "€500.00 and $200.00": each total in its own currency ('' = default formatting). Nothing: the zero amount. */
export function formatTotals(totals: readonly { currency: string; amount: Cents }[], fallback = ''): string {
  if (!totals.length) return moneyIn(0, fallback);
  const parts = totals.map((t) => moneyIn(t.amount, t.currency));
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
