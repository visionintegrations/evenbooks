/**
 * Evenbooks C3: exact report money. The ledger stores DECIMAL(13,3), so sums
 * are kept as BigInt thousandths ("milli") and only turned into a JSON number
 * (rounded half away from zero to cents) at the response edge.
 */
export type Milli = bigint;

export const ZERO: Milli = 0n;

/** Parses a DECIMAL value as returned by the driver (string or number). */
export const toMilli = (value: unknown): Milli => {
  if (value === null || value === undefined || value === '') return ZERO;
  let text =
    typeof value === 'number' ? numberToPlain(value) : String(value).trim();
  if (!/^[-+]?\d*(\.\d*)?$/.test(text) || text === '' || text === '.') {
    throw new Error(`Not a decimal amount: ${String(value)}`);
  }
  let negative = false;
  if (text.startsWith('-') || text.startsWith('+')) {
    negative = text.startsWith('-');
    text = text.slice(1);
  }
  const [whole = '0', fraction = ''] = text.split('.');
  const digits = (fraction + '0000').slice(0, 4);
  // Round the 4th decimal half away from zero (the ledger has 3, numbers may have more).
  let milli = BigInt(whole || '0') * 1000n + BigInt(digits.slice(0, 3));
  if (Number(digits[3]) >= 5) milli += 1n;
  return negative ? -milli : milli;
};

/** Parses a decimal into a BigInt scaled by 10^scale (extra digits truncated). */
const toScaled = (value: unknown, scale: number): bigint => {
  let text =
    typeof value === 'number' ? value.toFixed(scale) : String(value).trim();
  if (!/^[-+]?\d*(\.\d*)?$/.test(text) || text === '' || text === '.') {
    throw new Error(`Not a decimal: ${String(value)}`);
  }
  const negative = text.startsWith('-');
  if (/^[-+]/.test(text)) text = text.slice(1);
  const [whole = '0', fraction = ''] = text.split('.');
  const scaled =
    BigInt(whole || '0') * 10n ** BigInt(scale) +
    BigInt((fraction + '0'.repeat(scale)).slice(0, scale) || '0');
  return negative ? -scaled : scaled;
};

const RATE_SCALE = 10;

/**
 * amount x exchange rate in exact decimal, rounded half away from zero to
 * thousandths. A missing or zero rate counts as 1 (base currency).
 */
export const milliTimesRate = (amount: unknown, rate: unknown): Milli => {
  const milli = toMilli(amount);
  if (rate === null || rate === undefined || rate === '' || Number(rate) === 0)
    return milli;
  const r = toScaled(rate, RATE_SCALE);
  const product = milli * r;
  const unit = 10n ** BigInt(RATE_SCALE);
  const negative = product < 0n;
  const abs = negative ? -product : product;
  const rounded = (abs + unit / 2n) / unit;
  return negative ? -rounded : rounded;
};

const numberToPlain = (value: number): string => {
  if (!Number.isFinite(value)) throw new Error(`Not a finite amount: ${value}`);
  // toFixed(4) avoids exponent notation and float noise beyond the 4th decimal.
  return value.toFixed(4);
};

/** Rounds thousandths to cents, half away from zero. */
export const milliToCents = (milli: Milli): bigint => {
  const negative = milli < 0n;
  const abs = negative ? -milli : milli;
  const cents = (abs + 5n) / 10n;
  return negative ? -cents : cents;
};

/** JSON number with at most two decimals, e.g. 1289.47. */
export const milliToNumber = (milli: Milli): number => {
  const cents = milliToCents(milli);
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  const n = Number(text);
  return negative && n !== 0 ? -n : n;
};

export const sumMilli = (values: Iterable<Milli>): Milli => {
  let total = ZERO;
  for (const v of values) total += v;
  return total;
};

/** Amount of a ledger line signed by its account's normal balance. */
export const normalAmount = (
  debit: Milli,
  credit: Milli,
  normal: 'debit' | 'credit' | string,
): Milli => (normal === 'credit' ? credit - debit : debit - credit);
