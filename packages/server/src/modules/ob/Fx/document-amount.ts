import { toUnits } from './fx-money';
import { homeRoundingScale } from './LedgerBalanceGuard';

/**
 * Evenbooks: whether an amount applied to a document is more than what is left on it. Both are
 * in the document's currency and compared in its smallest unit, so float noise in the amount
 * due (3317.20 - 3280.00 = 37.19999...) doesn't refuse the exact final payment.
 */
export const exceedsDocumentAmount = (
  amount: unknown,
  remaining: unknown,
  currencyCode?: string | null,
): boolean => {
  const scale = homeRoundingScale(currencyCode);

  return toUnits(amount, scale) > toUnits(remaining, scale);
};
