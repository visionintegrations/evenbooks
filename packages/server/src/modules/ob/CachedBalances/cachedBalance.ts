import { divRound, rateScaled, RATE_SCALE, toScaled } from '../Fx/fx-money';

/**
 * Evenbooks: the one rule for the cached balances (`accounts.amount` and
 * `contacts.balance`), shared by the live ledger storage and the migration
 * that recomputes them. Fixed decimals (BigInt) only.
 *
 * - Debits and credits are rounded to 3 decimals first, as the ledger columns
 *   store them, so a revert (which reads the stored rows) cancels the post.
 * - A home-currency account or contact sums its lines in home currency.
 * - A foreign one sums only the lines in its own currency, each divided by
 *   its rate, and rounds the sum to the cached column's scale.
 */
export const ACCOUNT_BALANCE_SCALE = 5;
export const CONTACT_BALANCE_SCALE = 3;
const LEDGER_SCALE = 3;
/** Decimals kept per foreign line before the sum is rounded. */
const WORK_SCALE = 15;

export interface BalanceLine {
  debit?: unknown;
  credit?: unknown;
  currencyCode?: string | null;
  exchangeRate?: unknown;
}

/** An amount in 10^-3 units, rounded half away from zero as DECIMAL(13,3) does. */
export const ledgerMilli = (value: unknown): bigint => {
  if (value === null || value === undefined || value === '') return 0n;
  // The shortest decimal text is what reaches the database. Exponent notation
  // (a tiny or huge number) goes through the numeric path.
  const text = String(value);
  return toScaled(/e/i.test(text) ? Number(value) : text, LEDGER_SCALE);
};

/** Debit less credit (or the reverse for a credit-normal account), in 10^-3 units. */
export const signedMilli = (line: BalanceLine, normal: string): bigint => {
  const net = ledgerMilli(line.debit) - ledgerMilli(line.credit);
  return normal === 'credit' ? -net : net;
};

/** A home amount in 10^-3 units at the line's rate, in 10^-WORK_SCALE foreign units. */
export const foreignWork = (milli: bigint, rate: unknown): bigint =>
  divRound(
    milli * 10n ** BigInt(WORK_SCALE - LEDGER_SCALE + RATE_SCALE),
    rateScaled(rate),
  );

export const roundWork = (work: bigint, scale: number): bigint =>
  divRound(work, 10n ** BigInt(WORK_SCALE - scale));

export const milliToUnits = (milli: bigint, scale: number): bigint =>
  milli * 10n ** BigInt(scale - LEDGER_SCALE);

/**
 * The change one commit makes to a cached balance, in units of 10^-scale.
 * `foreignCurrency` is undefined for a home-currency account or contact.
 */
export const cachedBalanceChange = (
  lines: Array<BalanceLine & { accountNormal?: string }>,
  scale: number,
  foreignCurrency?: string | null,
): bigint => {
  if (foreignCurrency === undefined) {
    const milli = lines.reduce(
      (sum, l) => sum + signedMilli(l, l.accountNormal),
      0n,
    );
    return milliToUnits(milli, scale);
  }
  const work = lines
    .filter((l) => (l.currencyCode ?? null) === foreignCurrency)
    .reduce(
      (sum, l) =>
        sum + foreignWork(signedMilli(l, l.accountNormal), l.exchangeRate),
      0n,
    );
  return roundWork(work, scale);
};
