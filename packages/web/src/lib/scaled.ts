/**
 * Exact fixed-scale decimals kept as integers, for values that are not cents: trip miles are hundredths
 * (DECIMAL(10,2)) and mileage rates are ten-thousandths (DECIMAL(13,4)). Text is parsed digit by digit, never
 * through float arithmetic, so 0.7055 stays 7055 and goes back to the engine as the string "0.7055".
 * Hourly rates (three decimals) use `lib/rate.ts`; money uses cents (`lib/money.ts`).
 */

/** Hundredths of a mile (120.5 mi → 12050). */
export type Centi = number;
/** Ten-thousandths of the currency unit per mile (0.7 → 7000). */
export type RateTenThousandths = number;

const DECIMAL = /^(\d*)(?:\.(\d*))?$/;

/**
 * Typed or engine text ("120.5", "1,250", 0.7055) → integer at `scale`. null when blank, negative, not a number
 * or with more fraction digits than `scale` (refused, never rounded, as the engine does). Trailing zeros past
 * the scale are fine ("0.70000" at scale 4 → 7000).
 */
export function parseScaled(input: unknown, scale: number): number | null {
  if (input === null || input === undefined) return null;
  let text: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) return null;
    text = String(input);
    // An engine number with an exponent (1e-7) has too many digits for any scale we use.
    if (/e/i.test(text)) return null;
  } else if (typeof input === 'string') {
    text = input.trim().replace(/[$,\s]/g, '');
  } else {
    return null;
  }
  const m = DECIMAL.exec(text);
  if (!m || text === '' || text === '.') return null;
  const fraction = (m[2] ?? '').replace(/0+$/, '');
  if (fraction.length > scale) return null;
  const value =
    Number(m[1] || '0') * 10 ** scale + Number((fraction + '0'.repeat(scale)).slice(0, scale) || '0');
  return Number.isSafeInteger(value) ? value : null;
}

/** Integer at `scale` → plain decimal text with at least `minDigits` fraction digits ("7000, 4, 2" → "0.70"). */
export function formatScaled(value: number, scale: number, minDigits = scale, group = false): string {
  const neg = value < 0;
  const abs = Math.abs(value);
  const base = 10 ** scale;
  const whole = Math.floor(abs / base);
  let fraction = String(abs % base).padStart(scale, '0');
  while (fraction.length > minDigits && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  const wholeText = group ? whole.toLocaleString('en-US') : String(whole);
  return `${neg ? '-' : ''}${wholeText}${fraction ? `.${fraction}` : ''}`;
}

/** Miles for display: grouped, two decimals (120.50). */
export const formatMiles = (centi: Centi): string => formatScaled(centi, 2, 2, true);
/** Miles for an input field: no grouping, decimals only when needed (120.5). */
export const milesInputText = (centi: Centi | null | undefined): string =>
  centi === null || centi === undefined ? '' : formatScaled(centi, 2, 0);
/** Miles for a request body: exact decimal text. */
export const milesWire = (centi: Centi): string => formatScaled(centi, 2, 2);

/** A rate per mile for display: at least two decimals, up to four (0.70, 0.655, 0.7055). */
export const formatRatePerMile = (rate: RateTenThousandths): string => formatScaled(rate, 4, 2, true);
/** A rate for an input field (no grouping). */
export const ratePerMileInputText = (rate: RateTenThousandths | null | undefined): string =>
  rate === null || rate === undefined ? '' : formatScaled(rate, 4, 2);
/** A rate for a request body: exact decimal text with four places. */
export const ratePerMileWire = (rate: RateTenThousandths): string => formatScaled(rate, 4, 4);

/**
 * Deduction in cents: miles (hundredths) × rate (ten-thousandths), rounded half up to cents, in BigInt so no
 * product is ever a float. Matches the engine's `tripDeductionCents` (used by the sample data).
 */
export function deductionCents(miles: Centi, rate: RateTenThousandths): number {
  const product = BigInt(miles) * BigInt(rate); // scale 6
  return Number((product + 5_000n) / 10_000n);
}
