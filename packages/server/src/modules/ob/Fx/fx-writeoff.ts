import { homeRoundingScale } from './LedgerBalanceGuard';
import {
  centsToNumber,
  homeCents,
  isHomeRate,
  toUnits,
  unitsToNumber,
} from './fx-money';

/** Ledger amounts are stored to the milli (3 decimals). */
const LEDGER_SCALE = 3;

/**
 * Evenbooks P9b (G22): the home-currency amount of a bad-debt write-off. The
 * write-off GL entries (SaleInvoiceWriteoffGL) and the `writtenoff` audit
 * entry both take it from here, so the ledger and the audit log record the
 * same number.
 *
 * - Home-currency invoice (rate 1 or missing): the amount itself, no
 *   conversion, to the milli the ledger stores.
 * - Foreign invoice, 2-decimal home currency: round_half_away(amount x rate,
 *   2 dp) computed exactly (homeCents), never as a float product. That is
 *   also what the FX settlement takes the write-off to have relieved from
 *   A/R (fx-settlement, write-offs at the document rate).
 * - Foreign invoice, 3-decimal home currency (KWD, BHD, ...): null. homeCents
 *   works in cents and there is no exact 3-decimal product helper yet, so the
 *   caller keeps its previous behaviour (follow-up, see
 *   docs/evenbooks/design/m8-p9-small-items.md).
 */
export const writeoffHomeAmount = (
  amount: unknown,
  exchangeRate: unknown,
  homeCurrency?: string | null,
): number | null => {
  if (isHomeRate(exchangeRate)) {
    return unitsToNumber(toUnits(amount, LEDGER_SCALE), LEDGER_SCALE);
  }
  if (homeRoundingScale(homeCurrency) !== 2) return null;
  return centsToNumber(homeCents(amount, exchangeRate));
};
