/**
 * M8-FX slice 4 (design/m8-fx-multi-currency.md, "Slice 4 web"): foreign amount + home equivalent on the Sales and
 * Expenses lists and the customer and vendor pages. Pure.
 *
 * A row is foreign when multi-currency is on and its currency (the document's `currency_code`, else its contact's
 * currency, which is what the engine stores on the document; never the contact's for expenses and purchase orders)
 * is not home. Its home equivalent is the amount times
 * the document's stored rate, rounded half away from zero like the engine (`lib/fx.ts homeCents`); without a
 * stored rate it is unknown (null) and the list says so instead of guessing. With multi-currency off, or only home
 * rows, nothing changes: `withFx` hands back the very same rows and `showFx` is false.
 */
import type { FxSettings } from '@/data/types';
import { isForeign } from '@/features/currencies/doc-fx';
import { homeCents } from '@/lib/fx';
import { formatMoney, type Cents } from '@/lib/money';
import type { TxnRow } from './transaction-filters';

export interface TxnFx {
  /** Document currency (upper case). */
  currency: string;
  /** Stored rate (canonical text), or null when the engine sent none. */
  rate: string | null;
  /** Home equivalent of `amount`, or null without a rate. */
  home: Cents | null;
  /** Home equivalent of `balance`, or null without a rate. */
  homeBalance: Cents | null;
}

/**
 * Kinds whose currency is never the contact's by default: an expense is paid from an account (a home bank pays a
 * foreign vendor in home currency) and a purchase order is not posted. They use their own currency, else home.
 */
const NO_CONTACT_FALLBACK: ReadonlySet<TxnRow['kind']> = new Set(['expense', 'purchase-order']);

/** The row's currency: the document's own, else its contact's (from the customer or vendor list), else null (home). */
export function rowCurrency(r: TxnRow, contactCurrency: ReadonlyMap<string, string>): string | null {
  if (r.doc?.currency) return r.doc.currency;
  if (NO_CONTACT_FALLBACK.has(r.kind)) return null;
  return contactCurrency.get(r.contactId) ?? null;
}

/** Foreign amounts for one row, or null for a home row (or with multi-currency off). */
export function txnFx(
  r: TxnRow,
  fx: FxSettings | null | undefined,
  contactCurrency: ReadonlyMap<string, string>,
): TxnFx | null {
  const currency = rowCurrency(r, contactCurrency);
  if (!currency || !isForeign(fx, currency)) return null;
  const rate = r.doc?.exchangeRate ?? null;
  return {
    currency: currency.toUpperCase(),
    rate,
    home: rate ? homeCents(r.amount, rate) : null,
    homeBalance: rate ? homeCents(r.balance, rate) : null,
  };
}

/** Rows with `fx` set on the foreign ones. Off or no foreign row: the same array, untouched. */
export function withFx(
  rows: TxnRow[],
  fx: FxSettings | null | undefined,
  contactCurrency: ReadonlyMap<string, string>,
): TxnRow[] {
  if (!fx?.enabled) return rows;
  let changed = false;
  const out = rows.map((r) => {
    const f = txnFx(r, fx, contactCurrency);
    if (!f) return r;
    changed = true;
    return { ...r, fx: f };
  });
  return changed ? out : rows;
}

/** Show the foreign / home columns: multi-currency on and at least one foreign row. */
export function showFx(rows: readonly TxnRow[], fx: FxSettings | null | undefined): boolean {
  return Boolean(fx?.enabled) && rows.some((r) => r.fx);
}

/** The amount in home currency: the row's own for home rows, the converted one (or null) for foreign rows. */
export const homeAmount = (r: TxnRow): Cents | null => (r.fx ? r.fx.home : r.amount);
export const homeBalance = (r: TxnRow): Cents | null => (r.fx ? r.fx.homeBalance : r.balance);

/** id → currency code of every contact that has one (customers or vendors). */
export function currencyByContact(contacts: readonly { id: string; currency?: string | null }[] | undefined) {
  return new Map((contacts ?? []).filter((c) => c.currency).map((c) => [c.id, c.currency!.toUpperCase()]));
}

/**
 * A contact's own-currency amount (customer or vendor balance, a row on its page): as before for a home contact
 * ("$1,000.00"), "1,000.00 EUR" for a foreign one (the engine keeps a foreign contact's balance in its currency).
 */
export function contactAmountText(
  cents: Cents,
  currency: string | null | undefined,
  fx: FxSettings | null | undefined,
): string {
  return isForeign(fx, currency)
    ? `${formatMoney(cents)} ${currency!.toUpperCase()}`
    : formatMoney(cents, { symbol: true });
}

/** Home equivalent of a foreign document amount at its stored rate; null without a rate. */
export const homeAt = (cents: Cents, rate: string | null | undefined): Cents | null =>
  rate ? homeCents(cents, rate) : null;

/** A money-bar figure in home currency, plus how many foreign amounts were left out for want of a stored rate. */
export interface HomeTotal {
  amount: Cents;
  /** Foreign amounts with no stored rate: left out of `amount` (never added in their own units). */
  unconverted: number;
}

export const emptyHomeTotal = (): HomeTotal => ({ amount: 0, unconverted: 0 });

/**
 * Add one amount to a home total: as it is when its currency is home (or multi-currency is off), else at its
 * document's stored rate (`homeCents`); without a rate it is counted in `unconverted` and left out.
 */
export function addHome(
  t: HomeTotal,
  cents: Cents,
  currency: string | null | undefined,
  rate: string | null | undefined,
  fx: FxSettings | null | undefined,
): void {
  if (!isForeign(fx, currency)) {
    t.amount += cents;
    return;
  }
  const home = rate ? homeCents(cents, rate) : null;
  if (home === null) t.unconverted += 1;
  else t.amount += home;
}
