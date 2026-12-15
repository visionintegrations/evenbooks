/**
 * Evenbooks M8-FX: exact home-currency money. Rates are home units per one
 * foreign unit, kept to 9 decimals. Every home amount is
 * round_half_away(foreign x rate, 2 dp), computed in BigInt, never as a JS
 * float product. Same approach as ob/Reports/money.ts.
 */
export type Cents = bigint;

export const RATE_SCALE = 9;
const RATE_UNIT = 10n ** BigInt(RATE_SCALE);
/** Amount inputs are read to 6 decimals (absorbs float noise, keeps ties exact). */
const AMOUNT_SCALE = 6;

const DECIMAL = /^[-+]?\d*(\.\d*)?$/;

const plain = (value: unknown, scale: number): string => {
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new Error(`Not a finite number: ${value}`);
    return value.toFixed(scale);
  }
  if (typeof value === 'bigint') return value.toString();
  const text = String(value ?? '').trim();
  if (!DECIMAL.test(text) || text === '' || /^[-+]?\.?$/.test(text))
    throw new Error(`Not a decimal: ${String(value)}`);
  return text;
};

/** Divides with rounding half away from zero. */
export const divRound = (numerator: bigint, denominator: bigint): bigint => {
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = (n * 2n + d) / (d * 2n);
  return negative ? -q : q;
};

/** Parses a decimal into a BigInt scaled by 10^scale, rounding half away from zero. */
export const toScaled = (value: unknown, scale: number): bigint => {
  let text = plain(value, scale + 1);
  const negative = text.startsWith('-');
  if (/^[-+]/.test(text)) text = text.slice(1);
  const [whole = '0', fraction = ''] = text.split('.');
  const extended = (fraction + '0'.repeat(scale + 1)).slice(0, scale + 1);
  const raw =
    BigInt(whole || '0') * 10n ** BigInt(scale + 1) + BigInt(extended);
  // Half away from zero: the first dropped digit decides.
  const scaled = raw / 10n + (raw % 10n >= 5n ? 1n : 0n);
  return negative ? -scaled : scaled;
};

/** Amount (number or decimal string) to cents, half away from zero. */
export const toCents = (value: unknown): Cents => {
  if (value === null || value === undefined || value === '') return 0n;
  return divRound(
    toScaled(value, AMOUNT_SCALE),
    10n ** BigInt(AMOUNT_SCALE - 2),
  );
};

/** Amount to integer units of 10^-scale (scale 0..6), half away from zero. */
export const toUnits = (value: unknown, scale: number): bigint => {
  if (value === null || value === undefined || value === '') return 0n;
  return divRound(
    toScaled(value, AMOUNT_SCALE),
    10n ** BigInt(AMOUNT_SCALE - scale),
  );
};

/** Integer units of 10^-scale to a JS number (exact to `scale` decimals). */
export const unitsToNumber = (units: bigint, scale: number): number => {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const unit = 10n ** BigInt(scale);
  const text =
    scale === 0
      ? `${abs}`
      : `${abs / unit}.${String(abs % unit).padStart(scale, '0')}`;
  return Number(negative ? `-${text}` : text);
};

/** Rate to a BigInt scaled by 10^9. A missing or zero rate counts as 1. */
export const rateScaled = (rate: unknown): bigint => {
  if (rate === null || rate === undefined || rate === '') return RATE_UNIT;
  const scaled = toScaled(rate, RATE_SCALE);
  return scaled === 0n ? RATE_UNIT : scaled;
};

export const isHomeRate = (rate: unknown): boolean =>
  rateScaled(rate) === RATE_UNIT;

/** round_half_away(amount x rate, 2 dp), exact. */
export const homeCents = (amount: unknown, rate: unknown): Cents => {
  const a = toScaled(amount ?? 0, AMOUNT_SCALE);
  return divRound(
    a * rateScaled(rate),
    10n ** BigInt(AMOUNT_SCALE - 2) * RATE_UNIT,
  );
};

/**
 * Splits round(sum(amounts) x rate) into one part per amount (largest
 * remainder): each part is its own product rounded down, plus one cent for
 * the largest remainders (earlier first on ties) until the parts sum to the
 * rounded total. Parts of one payment then add up to what the whole posted.
 * Negative amounts are not split: each is rounded on its own.
 */
export const homeCentsAllocation = (
  amounts: unknown[],
  rate: unknown,
): Cents[] => {
  const unit = 10n ** BigInt(AMOUNT_SCALE - 2) * RATE_UNIT;
  const products = amounts.map(
    (a) => toScaled(a ?? 0, AMOUNT_SCALE) * rateScaled(rate),
  );
  if (products.some((p) => p < 0n)) {
    return amounts.map((a) => homeCents(a, rate));
  }
  const parts = products.map((p) => p / unit);
  const total = divRound(
    products.reduce((s, p) => s + p, 0n),
    unit,
  );
  let leftover = total - parts.reduce((s, c) => s + c, 0n);
  const order = products
    .map((p, i) => ({ i, rem: p % unit }))
    .sort((x, y) => (y.rem > x.rem ? 1 : y.rem < x.rem ? -1 : x.i - y.i));
  for (const { i } of order) {
    if (leftover <= 0n) break;
    parts[i] += 1n;
    leftover -= 1n;
  }
  return parts;
};

/** Cents to a JS number (exact to 2 decimals). */
export const centsToNumber = (cents: Cents): number => {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return Number(negative ? `-${text}` : text);
};

export const INVALID_EXCHANGE_RATE = 'INVALID_EXCHANGE_RATE';

/**
 * Validates a user-entered rate: > 0, at most 9 decimals. Returns the
 * canonical decimal string (e.g. "1.100000000").
 */
export const normalizeRateInput = (value: unknown): string | null => {
  const text =
    typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : String(value ?? '').trim();
  if (!/^\d+(\.\d{1,9})?$/.test(text)) return null;
  const scaled = toScaled(text, RATE_SCALE);
  if (scaled <= 0n) return null;
  if (scaled >= 10n ** 10n * RATE_UNIT) return null; // DECIMAL(19,9)
  return `${scaled / RATE_UNIT}.${String(scaled % RATE_UNIT).padStart(RATE_SCALE, '0')}`;
};

/**
 * A document amount in home currency as a JS number: the amount itself at
 * rate 1 (home documents keep their stored precision), else
 * round_half_away(amount x rate, 2 dp), exact.
 */
export const homeAmount = (amount: unknown, rate: unknown): number =>
  isHomeRate(rate)
    ? Number(amount) || 0
    : centsToNumber(homeCents(amount ?? 0, rate));

/** Cents to a decimal string with 2 places (e.g. "-1.00"). */
export const centsToString = (cents: Cents): string => {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

/**
 * The rate (9 dp, half away from zero) that turns `amount` foreign into
 * `homeAmount` home, or null when no 9-dp rate reproduces the home amount
 * to the cent (or either amount is not positive).
 */
export const deriveRate = (
  amount: unknown,
  homeAmount: unknown,
): string | null => {
  const foreign = toScaled(amount, AMOUNT_SCALE);
  const home = toCents(homeAmount);
  if (foreign <= 0n || home <= 0n) return null;
  // rate x 10^9 = home x 10^(9 - 2) x 10^6 / foreign(10^6)
  const scaled = divRound(
    home * 10n ** BigInt(RATE_SCALE - 2) * 10n ** BigInt(AMOUNT_SCALE),
    foreign,
  );
  if (scaled <= 0n) return null;
  const rate = `${scaled / RATE_UNIT}.${String(scaled % RATE_UNIT).padStart(RATE_SCALE, '0')}`;
  return homeCents(amount, rate) === home ? rate : null;
};
