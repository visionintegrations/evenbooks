/**
 * Evenbooks P4a (D1): line tax for sales receipts and credit memos.
 *
 * The engine computes a line's tax unrounded (`ItemEntry.taxAmount`) while the document stores
 * `tax_amount_withheld` at 2 decimals. Receipts and credit memos post the per-line tax rounded
 * to cents and store the sum of those rounded figures, so the tax rows, the item rows and the
 * document total (deposit or A/R row) always agree to the cent and every ledger balances.
 */

/** The parts of an item entry the tax rows read (a model or a plain object). */
export interface TaxLineLike {
  taxAmount?: number | null;
  totalExcludingTax?: number;
  isInclusiveTax?: boolean | number | null;
}

const round2 = (value: number): number =>
  Math.round((Number(value) || 0) * 100) / 100;

/** The line's tax, rounded to cents. */
export function roundedLineTax(entry: TaxLineLike): number {
  return round2(Number(entry?.taxAmount) || 0);
}

/**
 * The line's amount excluding tax, after the line discount. For an inclusive-tax line the
 * rounded tax is taken out (not the unrounded one), so line + tax = the amount charged.
 */
export function lineTotalExcludingTax(entry: TaxLineLike): number {
  const total = Number(entry?.totalExcludingTax) || 0;
  if (!entry?.isInclusiveTax) return total;
  return total + (Number(entry?.taxAmount) || 0) - roundedLineTax(entry);
}

/** The document's tax: the sum of the rounded line taxes, in cents. */
export function documentTaxWithheld(entries: TaxLineLike[] = []): number {
  return round2(entries.reduce((sum, e) => sum + roundedLineTax(e), 0));
}

/**
 * The posted total of a sales document in SQL, mirroring the models' `total` getters
 * (subtotal - header discount + adjustment + exclusive tax), rounded to cents. A null discount
 * type counts as a percentage, as the getters do.
 * @param {string} prefix - Table alias with its dot (e.g. `t.`), or empty.
 */
const salesDocumentTotalSql = (prefix = ''): string =>
  `ROUND(COALESCE(${prefix}AMOUNT, 0) - (CASE WHEN ${prefix}DISCOUNT_TYPE = 'amount' ` +
  `THEN COALESCE(${prefix}DISCOUNT, 0) ELSE COALESCE(${prefix}AMOUNT, 0) * COALESCE(${prefix}DISCOUNT, 0) / 100 END) ` +
  `+ COALESCE(${prefix}ADJUSTMENT, 0) + (CASE WHEN COALESCE(${prefix}IS_INCLUSIVE_TAX, 0) = 0 ` +
  `THEN COALESCE(${prefix}TAX_AMOUNT_WITHHELD, 0) ELSE 0 END), 2)`;

/** A credit memo's posted total (what it credits to A/R), in SQL. */
export const creditNoteTotalSql = salesDocumentTotalSql;

/** A sales receipt's total (what it deposits), in SQL. */
export const saleReceiptTotalSql = salesDocumentTotalSql;
