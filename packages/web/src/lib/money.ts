/**
 * Money helpers for the UI.
 *
 * Amounts in the web app are integer **cents** (never floats). The engine is the source of truth for every
 * posted figure; these helpers only format values and compute live previews on forms (line amounts,
 * subtotals, tax). Rounding is half away from zero, per line, as in the engine. The totals order is NOT the
 * engine's: see `computeInvoiceTotals`.
 */

export type Cents = number;

export interface MoneyFormatOptions {
  currency?: string;
  /** Show a currency symbol. Tables usually omit it; totals show it. */
  symbol?: boolean;
  /** Divide by 1000 and suffix "K" (report option). */
  thousands?: boolean;
  /** Drop the cents (report option). */
  withoutCents?: boolean;
  /** How negatives render (report option). */
  negative?: 'minus' | 'parens' | 'trailing';
}

/** Round half away from zero to an integer. Math.round rounds -2.5 to -2, which is wrong for money. */
export function roundHalfAway(n: number): number {
  return Math.sign(n) * Math.round(Math.abs(n) + Number.EPSILON * Math.abs(n));
}

/** Parse "1,234.56" / "$1,234.56" / "(12.00)" / "-12" into cents. Returns null if not a number. */
export function parseMoney(input: string): Cents | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  // One sign at most: a leading "-" or wrapping parentheses. A "-" anywhere else ("1-2") is junk.
  const parens = /^\((.*)\)$/.exec(trimmed);
  const unwrapped = parens ? parens[1]!.trim() : trimmed;
  const minus = unwrapped.startsWith('-');
  const body = minus ? unwrapped.slice(1) : unwrapped;
  if (body.includes('-') || body.includes('(') || body.includes(')') || (parens && minus)) return null;
  const negative = parens !== null || minus;
  const cleaned = body.replace(/[$,\s]/g, '');
  if (!/^\d*(\.\d*)?$/.test(cleaned) || cleaned === '' || cleaned === '.') return null;
  const [whole = '0', frac = ''] = cleaned.split('.');
  const fracPadded = (frac + '000').slice(0, 3);
  // Round on the third decimal digit, half away from zero.
  let cents = Number(whole) * 100 + Number(fracPadded.slice(0, 2));
  if (Number(fracPadded[2]) >= 5) cents += 1;
  return negative ? -cents : cents;
}

export function formatMoney(cents: Cents, opts: MoneyFormatOptions = {}): string {
  const {
    currency = 'USD',
    symbol = false,
    thousands = false,
    withoutCents = false,
    negative = 'minus',
  } = opts;
  const abs = Math.abs(cents) / 100;
  const value = thousands ? abs / 1000 : abs;
  const digits = withoutCents ? 0 : thousands ? 1 : 2;
  const body = new Intl.NumberFormat('en-US', {
    style: symbol ? 'currency' : 'decimal',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
  const text = thousands ? `${body}K` : body;
  if (cents >= 0 || Object.is(Math.round(value * 10 ** digits), 0)) return text;
  switch (negative) {
    case 'parens':
      return `(${text})`;
    case 'trailing':
      return `${text}-`;
    default:
      return `-${text}`;
  }
}

/** Line amount = qty × rate, rounded to the cent. `rateCents` may carry fractional cents (e.g. 12.345). */
export function lineAmount(qty: number, rateCents: number): Cents {
  return roundHalfAway(qty * rateCents);
}

/**
 * True when qty × rate is not a whole number of cents (e.g. 3 × 0.125 = 0.375). The engine stores the
 * unrounded product, so the balance due would not match the rounded amount shown (see KNOWN_ISSUES).
 */
export function isSubCent(qty: number, rateCents: number): boolean {
  const x = Number((qty * rateCents).toFixed(6));
  return Math.abs(x - Math.round(x)) > 1e-6;
}

export const SUB_CENT_WARNING =
  'Quantity × rate isn’t a whole number of cents. The amount shown is rounded, but the balance may differ by a fraction of a cent.';

/** Back-compute a rate from an edited amount (QBO behaviour: editing Amount updates Rate). */
export function rateFromAmount(amountCents: Cents, qty: number): number {
  if (!qty) return amountCents;
  return amountCents / qty;
}

export interface InvoiceTotalsInput {
  lines: { amount: Cents; taxable: boolean; isSubtotal?: boolean }[];
  discount: { kind: 'percent' | 'value'; value: number }; // percent (e.g. 10) or cents
  taxRatePercent: number;
  shipping?: Cents;
  deposit?: Cents;
}

export interface InvoiceTotals {
  subtotal: Cents;
  discount: Cents;
  taxableSubtotal: Cents;
  tax: Cents;
  shipping: Cents;
  total: Cents;
  deposit: Cents;
  balanceDue: Cents;
}

/**
 * Totals block in QBO order: Subtotal · Discount · Taxable subtotal · Sales tax · Shipping · Total ·
 * Deposit · Balance due. Discount is applied before tax and spread proportionally over taxable lines.
 *
 * This is the QuickBooks order and the parity target. It diverges from the engine today, which taxes each
 * line on its pre-discount amount and computes total = subtotal - discount + tax, so with a discount the
 * engine's tax (and total) is higher than this preview. Tracked in docs/evenbooks/KNOWN_ISSUES.md; the
 * engine changes when Milestone 3 wires invoices to the API.
 */
export function computeInvoiceTotals(input: InvoiceTotalsInput): InvoiceTotals {
  const items = input.lines.filter((l) => !l.isSubtotal);
  const subtotal = items.reduce((s, l) => s + l.amount, 0);
  const taxableGross = items.filter((l) => l.taxable).reduce((s, l) => s + l.amount, 0);
  const rawDiscount =
    input.discount.kind === 'percent'
      ? roundHalfAway((subtotal * input.discount.value) / 100)
      : roundHalfAway(input.discount.value);
  const discount = Math.min(Math.max(rawDiscount, 0), Math.max(subtotal, 0));
  const taxableShare = subtotal === 0 ? 0 : roundHalfAway((discount * taxableGross) / subtotal);
  const taxableSubtotal = taxableGross - taxableShare;
  const tax = roundHalfAway((taxableSubtotal * input.taxRatePercent) / 100);
  const shipping = input.shipping ?? 0;
  const total = subtotal - discount + tax + shipping;
  const deposit = input.deposit ?? 0;
  return { subtotal, discount, taxableSubtotal, tax, shipping, total, deposit, balanceDue: total - deposit };
}
