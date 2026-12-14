/**
 * Evenbooks M7a: money at the online-payments boundary.
 *
 * Amounts are kept as integer thousandths ("milli", matching DECIMAL(13,3) in the DB) and as
 * integer minor units at the provider boundary. Conversion is done on decimal digits, never by
 * multiplying a float (so no `total * 100`).
 */

/** ISO 4217 minor-unit exponents that differ from 2. Exponents above 3 are not supported. */
const EXPONENTS: Record<string, number> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
};

export const currencyExponent = (currency: string): number =>
  EXPONENTS[String(currency || '').toUpperCase()] ?? 2;

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

/**
 * Parses a decimal string or number into integer thousandths, rounding half up on the fourth
 * decimal (engine getters such as `dueAmount` return float sums like 0.30000000000000004).
 */
export function toMilli(value: string | number): number {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid amount');
    // Up to 20 significant fraction digits; avoids exponent notation for normal amounts.
    text = Math.abs(value) < 1e-7 ? '0' : value.toFixed(10);
  } else {
    text = String(value ?? '').trim();
  }
  const match = DECIMAL.exec(text);
  if (!match) throw new Error('Invalid amount');
  const [, sign, whole, frac = ''] = match;
  const digits = (frac + '0000').slice(0, 4);
  let milli = Number(whole) * 1000 + Number(digits.slice(0, 3));
  if (Number(digits[3]) >= 5) milli += 1;
  if (!Number.isSafeInteger(milli)) throw new Error('Invalid amount');
  return sign && milli !== 0 ? -milli : milli;
}

/** Thousandths as an exact decimal string with three places. */
export function milliToDecimal(milli: number): string {
  if (!Number.isSafeInteger(milli)) throw new Error('Invalid amount');
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const frac = String(abs % 1000).padStart(3, '0');
  return `${sign}${Math.floor(abs / 1000)}.${frac}`;
}

/** Thousandths as a JS number for engine DTOs (exact for amounts with three decimals). */
export const milliToNumber = (milli: number): number =>
  Number(milliToDecimal(milli));

/** Thousandths to provider minor units. Throws if the amount is finer than the currency allows. */
export function milliToMinor(milli: number, currency: string): number {
  if (!Number.isSafeInteger(milli)) throw new Error('Invalid amount');
  const factor = 10 ** (3 - currencyExponent(currency));
  if (milli % factor !== 0) {
    throw new Error('Amount has more decimals than the currency allows');
  }
  return milli / factor;
}

/** Provider minor units to thousandths. */
export function minorToMilli(minor: number, currency: string): number {
  if (!Number.isSafeInteger(minor)) throw new Error('Invalid amount');
  return minor * 10 ** (3 - currencyExponent(currency));
}
