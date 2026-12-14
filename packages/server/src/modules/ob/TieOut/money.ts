/**
 * Evenbooks M3: money helpers for the tie-out report. All arithmetic is in bigint cents; amounts leave the
 * module as decimal strings ("1234.56"). See docs/evenbooks/design/m3-tie-out.md.
 */

/**
 * Strict parser for an amount as a report export shows it: "$1,234.56", "-1,234.56", "(1,234.56)", "1,234.56-".
 * Returns null for text that is not an amount (more than two decimals included). Empty text is zero.
 */
export function parseMoneyToCentsBig(input: string | number): bigint | null {
  let text: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    // Shortest round-trip form: a cell typed as 1234.56 reads back as "1234.56", never as a float sum.
    text = String(input);
    if (/e/i.test(text)) text = input.toFixed(2);
  } else {
    text = input;
  }
  text = text.replace(/[\s\u00a0\u202f]/g, '');
  if (!text) return 0n;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.endsWith('-')) {
    negative = !negative;
    text = text.slice(0, -1);
  }
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  }
  text = text.replace(/^[$€£¥]|^[A-Z]{3}(?=\d)/, '');
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  }
  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d{0,2})?$/.test(text) || !/\d/.test(text)) {
    return null;
  }
  const [whole, frac = ''] = text.replace(/,/g, '').split('.');
  const cents = BigInt(whole || '0') * 100n + BigInt((frac + '00').slice(0, 2));
  return negative ? -cents : cents;
}

export interface EngineCents {
  cents: bigint;
  /** True when the engine amount had a non-zero third decimal (rounded half-even to cents). */
  subCent: boolean;
}

/** An engine amount (a JS number over a decimal(13,3) column) as exact thousandths, via toFixed(3). */
export function engineToMilli(value: unknown): bigint {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return 0n;
  const fixed = n.toFixed(3);
  const milli = BigInt(fixed.replace('-', '').replace('.', ''));
  return fixed.startsWith('-') ? -milli : milli;
}

/** Thousandths -> cents, rounded half to even; flags a non-zero third decimal. */
export function milliToCents(milli: bigint): EngineCents {
  const negative = milli < 0n;
  const abs = negative ? -milli : milli;
  let cents = abs / 10n;
  const rest = abs % 10n;
  if (rest > 5n || (rest === 5n && cents % 2n === 1n)) cents += 1n;
  return { cents: negative ? -cents : cents, subCent: rest !== 0n };
}

/**
 * Converts an engine amount to cents once: to thousandths, then half-even to cents. No float arithmetic
 * happens after this point.
 */
export const engineToCents = (value: unknown): EngineCents =>
  milliToCents(engineToMilli(value));

/** bigint cents -> "1234.56" / "-0.05". */
export function centsToString(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/** "1234.56" (as stored) -> bigint cents. */
export function stringToCents(text: string): bigint {
  const cents = parseMoneyToCentsBig(text);
  return cents ?? 0n;
}

export const sumCents = (values: bigint[]): bigint =>
  values.reduce((a, b) => a + b, 0n);
