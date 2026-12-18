/**
 * M8-FX slice 3 rules for transaction forms, pure (design/m8-fx-multi-currency.md, "Slice 3 web").
 *
 * A document is foreign when multi-currency is on and its contact's currency is not the home currency. Only then
 * does a form show the rate and send `exchange_rate`; everything else keeps the exact payload it had before.
 * Rates stay decimal strings; home amounts come from `homeCents` (exact BigInt), for display only.
 */
import type { ExchangeRate, FxSettings } from '@/data/types';
import { canonicalRate, homeCents, rateParts } from '@/lib/fx';
import type { Cents } from '@/lib/money';
import { parseRate } from './fx-model';

/** True when a document in `currency` needs an exchange rate. Off, unknown or home: false. */
export function isForeign(fx: FxSettings | null | undefined, currency: string | null | undefined): boolean {
  if (!fx?.enabled || !fx.baseCurrency || !currency) return false;
  return currency.toUpperCase() !== fx.baseCurrency.toUpperCase();
}

/** The engine's default (R5): the latest stored rate for `code` on or before `date`, or null. */
export function rateOnDate(rates: readonly ExchangeRate[], code: string, date: string): string | null {
  let best: ExchangeRate | null = null;
  for (const r of rates) {
    if (r.currencyCode !== code.toUpperCase() || !date || r.date > date) continue;
    if (!best || r.date > best.date) best = r;
  }
  return best ? best.rate : null;
}

/** A form's currency state: what the rate field holds and whether it applies. */
export interface DocFx {
  foreign: boolean;
  /** Document (contact) currency. */
  currency: string;
  home: string;
  /** What the rate field holds (typed or defaulted). */
  rateText: string;
  /**
   * Edit mode: the document's stored rate (canonical text). Accepted as-is while unchanged, even past the typing
   * limits of `parseRate` (a stored rate over 15 significant digits must not block saving the document again).
   */
  savedRate?: string | null;
}

/** The unchanged stored rate of an edited document, or null. */
function unchangedSavedRate(fx: DocFx): string | null {
  return fx.savedRate && fx.rateText.trim() === fx.savedRate ? fx.savedRate : null;
}

/** Why Save can't go ahead (foreign document without a usable rate), or null. */
export function fxRateProblem(fx: DocFx): string | null {
  if (!fx.foreign) return null;
  if (!fx.rateText.trim()) return `Enter the exchange rate for ${fx.currency}.`;
  if (unchangedSavedRate(fx)) return null;
  const parsed = parseRate(fx.rateText);
  return 'error' in parsed ? parsed.error : null;
}

/** The canonical rate string of a foreign document, or null (home document or invalid rate). */
export function fxRate(fx: DocFx): string | null {
  if (!fx.foreign) return null;
  const saved = unchangedSavedRate(fx);
  if (saved) return saved;
  const parsed = parseRate(fx.rateText);
  return 'rate' in parsed ? parsed.rate : null;
}

/** Spread into a save input: `{ exchangeRate }` for a foreign document with a valid rate, else nothing at all. */
export function fxInput(fx: DocFx): { exchangeRate?: string } {
  const rate = fxRate(fx);
  return rate ? { exchangeRate: rate } : {};
}

/** Home equivalent of a foreign amount for display, or null when there is no usable rate. */
export function homeEquivalent(fx: DocFx, foreign: Cents): Cents | null {
  const rate = fxRate(fx);
  return rate ? homeCents(foreign, rate) : null;
}

/** The engine's stored document rate (number or string) → rate text for the field; '' when absent or 1 at home. */
export function storedRateText(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  // String-safe trim ("1.100000000" → "1.1"); not parseRate, whose typing limits must not drop a stored rate.
  const rate = canonicalRate(raw);
  return rate && rateParts(rate) ? rate : '';
}

// --- Pay bills: several vendors, possibly several currencies ------------------------------------------------

/**
 * Bills a payment from an account in `accountCurrency` can settle: from a home account, every bill; from a
 * foreign account, only bills in that currency (the engine refuses other pairs). '' = home.
 */
export function billPayableFrom(
  billCurrency: string,
  accountCurrency: string | null | undefined,
  home: string,
): boolean {
  const acct = (accountCurrency || home).toUpperCase();
  const bill = (billCurrency || home).toUpperCase();
  return acct === home.toUpperCase() || acct === bill;
}

/** Foreign currencies among the picked bills, sorted: each needs one rate on the payment. */
export function foreignCurrencies(
  currencies: readonly (string | null | undefined)[],
  fx: FxSettings | null | undefined,
): string[] {
  const out = new Set<string>();
  for (const c of currencies) if (c && isForeign(fx, c)) out.add(c.toUpperCase());
  return [...out].sort();
}

/**
 * Pay bills lines with each foreign bill's rate: `currencyOf(line)` is the line's bill currency, `rates` the
 * checked rate per foreign currency. Home bills' lines come back unchanged (no `exchangeRate` key).
 */
export function linesWithRates<T extends { vendorId: string }>(
  lines: readonly T[],
  currencyOf: (line: T) => string | null | undefined,
  rates: Readonly<Record<string, string>>,
  fx: FxSettings | null | undefined,
): (T & { exchangeRate?: string })[] {
  return lines.map((l) => {
    const code = currencyOf(l);
    if (!code || !isForeign(fx, code)) return l;
    const rate = rates[code.toUpperCase()];
    return rate ? { ...l, exchangeRate: rate } : l;
  });
}

// --- Slice 4: lists ------------------------------------------------------------------------------------------

/**
 * A list row's `currency_code` and stored `exchange_rate` (camelised) → `{ currency, exchangeRate }`, only the keys
 * the engine actually sent, so home rows and older builds map exactly as before.
 */
export function docFxFields(raw: { currencyCode?: unknown; exchangeRate?: unknown }): {
  currency?: string;
  exchangeRate?: string;
} {
  const code = typeof raw.currencyCode === 'string' ? raw.currencyCode.trim().toUpperCase() : '';
  const rate = storedRateText(raw.exchangeRate);
  return { ...(code ? { currency: code } : {}), ...(rate ? { exchangeRate: rate } : {}) };
}
