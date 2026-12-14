/**
 * Evenbooks (B4): fixed-decimal money in thousandths (the ledger's DECIMAL(13,3) scale), held as BigInt.
 * Values arrive from MySQL as decimal strings (or numbers already rounded to 3 places); they are parsed from their
 * decimal text, never multiplied as floats.
 */

export function toMilli(value: unknown): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  // A JS number is first rendered as plain decimal text (enough digits to round correctly at the 3rd place).
  const text =
    typeof value === 'number' ? value.toFixed(6) : String(value).trim();
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(text);
  if (!m) throw new Error(`Not a decimal amount: ${text}`);
  const negative = m[1] === '-';
  const whole = m[2] || '0';
  const frac = (m[3] ?? '').padEnd(4, '0');
  let milli = BigInt(whole) * 1000n + BigInt(frac.slice(0, 3));
  if (Number(frac[3]) >= 5) milli += 1n; // half away from zero (sign applied after)
  return negative ? -milli : milli;
}

export function milliToString(milli: bigint): string {
  const negative = milli < 0n;
  const abs = negative ? -milli : milli;
  const whole = abs / 1000n;
  const frac = String(abs % 1000n).padStart(3, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/** Back to the engine's number type (exact for any DECIMAL(13,3) value). */
export function fromMilli(milli: bigint): number {
  return Number(milliToString(milli));
}
