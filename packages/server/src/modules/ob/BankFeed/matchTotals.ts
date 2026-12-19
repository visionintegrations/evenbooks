/**
 * Evenbooks C1: the totals of a bank match, compared exactly in integer units of the currency.
 */
import { Currencies } from '@/utils/currencies';
import { toUnits } from '@/modules/ob/Fx/fx-money';

/** Decimals the books keep for every currency; a currency with more (KWD, BHD) uses its own. */
const BOOK_SCALE = 2;

/** Decimals money of a currency is compared at. */
export const moneyScale = (currencyCode?: string | null): number =>
  Math.max(
    BOOK_SCALE,
    Currencies[currencyCode ?? '']?.decimal_digits ?? BOOK_SCALE,
  );

/**
 * Whether the matched records add up to the bank lines. Each amount is rounded to the currency's
 * decimals on its own (as it is shown and paid), then the sums must be equal.
 */
export function matchTotalsEqual(
  records: { amount: number | string; transactionNormal?: string }[],
  lines: { amount: number | string; currencyCode?: string | null }[],
): boolean {
  const scale = Math.max(
    BOOK_SCALE,
    ...lines.map((l) => moneyScale(l.currencyCode)),
  );
  const recorded = records.reduce((sum, r) => {
    const units = toUnits(r.amount, scale);
    return r.transactionNormal === 'debit' ? sum + units : sum - units;
  }, 0n);
  const banked = lines.reduce((sum, l) => sum + toUnits(l.amount, scale), 0n);
  return recorded === banked;
}
