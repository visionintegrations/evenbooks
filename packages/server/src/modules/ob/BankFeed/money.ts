/**
 * Evenbooks C1: money in integer milli-units (the GL column scale, DECIMAL(13,3)).
 * Text amounts are parsed digit by digit, never through float multiplication.
 */

/** Rounds a number to milli-units (for values that already came from DECIMAL columns). */
export const toMilli = (v: unknown): number =>
  Math.round(Number(v || 0) * 1000);

export const fromMilli = (m: number): number => m / 1000;

/**
 * Parses a bank-statement amount: `1,234.56`, `$1,234.56`, `(12.50)`, `-12.50`, `12.50-`, `+7`.
 * Digits after the third decimal round half away from zero. Returns null when it is not a number.
 */
export function parseAmountToMilli(input: unknown): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') {
    return Number.isFinite(input) ? parseAmountToMilli(String(input)) : null;
  }
  let s = String(input).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.endsWith('-')) {
    negative = !negative;
    s = s.slice(0, -1).trim();
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }
  s = s.replace(/^[$€£¥]/, '').replace(/[,\s]/g, '');
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  const whole = m[1] || '0';
  const frac = (m[2] || '').padEnd(4, '0');
  let milli = Number(whole) * 1000 + Number(frac.slice(0, 3));
  if (Number(frac[3]) >= 5) milli += 1;
  if (!Number.isSafeInteger(milli)) return null;
  return negative && milli !== 0 ? -milli : milli;
}
