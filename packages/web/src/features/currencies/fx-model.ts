/**
 * M8-FX slice 2 rules, pure (design/m8-fx-multi-currency.md, "Slice 2 web"). Exchange rates are exact decimal
 * strings (home units per one foreign unit): never parsed into floats for arithmetic, only checked and trimmed.
 */
import type { Account, Currency, CurrencyInput, ExchangeRate, FxSettings } from '@/data/types';
import { ApiError, errorMessage } from '@/lib/api/errors';

/** Most decimals the engine stores on a rate (DECIMAL(19,9)). */
export const RATE_MAX_DECIMALS = 9;

/** Most digits before the decimal point (DECIMAL(19,9) holds 10). */
export const RATE_MAX_INT_DIGITS = 10;

/**
 * Most significant digits in all: payment routes send the rate as a JSON number, and a double gives back any
 * decimal of up to 15 significant digits exactly, so `Number(rate)` never changes the rate.
 */
export const RATE_MAX_SIGNIFICANT_DIGITS = 15;

/** Account types that can hold a foreign currency (the engine's `multiCurrency` account types). */
export const FX_ACCOUNT_TYPES: readonly string[] = ['cash', 'bank', 'credit-card'];

export const accountTakesCurrency = (accountType: string) => FX_ACCOUNT_TYPES.includes(accountType);

/**
 * Checks a typed rate and returns its canonical decimal string (no leading zeros, no trailing fractional zeros),
 * or an error message. Accepts `1.1`, `0.000123456`, `.5`; refuses signs, exponents, commas, zero, more than
 * nine decimals, more than ten digits before the point and more than 15 significant digits.
 */
export function parseRate(input: string): { rate: string } | { error: string } {
  const raw = input.trim();
  if (!raw) return { error: 'Enter a rate' };
  const m = /^(\d*)(?:\.(\d*))?$/.exec(raw);
  if (!m || (m[1] === '' && !m[2])) return { error: 'Enter the rate as a number, for example 1.0825' };
  const frac = (m[2] ?? '').replace(/0+$/, '');
  // Trailing zeros don't count: "1.1000000000" is 1.1.
  if (frac.length > RATE_MAX_DECIMALS) {
    return { error: `Use at most ${RATE_MAX_DECIMALS} decimal places` };
  }
  const int = (m[1] ?? '').replace(/^0+/, '') || '0';
  if (int.length > RATE_MAX_INT_DIGITS) {
    return { error: `Use at most ${RATE_MAX_INT_DIGITS} digits before the decimal point` };
  }
  if (`${int}${frac}`.replace(/^0+/, '').length > RATE_MAX_SIGNIFICANT_DIGITS) {
    return { error: `Use at most ${RATE_MAX_SIGNIFICANT_DIGITS} digits in all` };
  }
  if (int === '0' && !/[1-9]/.test(frac)) return { error: 'The rate must be greater than 0' };
  return { rate: frac ? `${int}.${frac}` : int };
}

/** "1 EUR = 1.1 USD" */
export const rateLabel = (code: string, rate: string, home: string) => `1 ${code} = ${rate} ${home}`;

/** The newest stored rate per currency (by date; rows may arrive in any order). */
export function latestRates(rates: readonly ExchangeRate[]): Map<string, ExchangeRate> {
  const out = new Map<string, ExchangeRate>();
  for (const r of rates) {
    const cur = out.get(r.currencyCode);
    if (!cur || r.date > cur.date) out.set(r.currencyCode, r);
  }
  return out;
}

/** One currency's rates, newest first. */
export const ratesFor = (rates: readonly ExchangeRate[], code: string) =>
  rates
    .filter((r) => r.currencyCode === code)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

/** Currencies with the home currency first, then by code. */
export const sortCurrencies = (list: readonly Currency[]) =>
  [...list].sort((a, b) => Number(b.isHome) - Number(a.isHome) || a.code.localeCompare(b.code));

/**
 * Codes used by a contact, an account or a stored rate (pass rates as `{ currency: r.currencyCode }`): those can't
 * be removed from the list, so a removal never leaves rows pointing at a missing currency.
 */
export function currenciesInUse(sources: readonly (readonly { currency?: string | null }[])[]): Set<string> {
  const used = new Set<string>();
  for (const list of sources) for (const x of list) if (x.currency) used.add(x.currency.toUpperCase());
  return used;
}

export const canRemoveCurrency = (c: Currency, used: Set<string>) => !c.isHome && !used.has(c.code);

/** Whether the contact/account currency picker shows: multi-currency on (sample and old engines: off). */
export const showCurrencyPicker = (fx: FxSettings | null | undefined) => Boolean(fx?.enabled);

// --- Adding a currency ----------------------------------------------------------------------------------------

function supportedCodes(): string[] {
  try {
    return (
      (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('currency') ??
      []
    );
  } catch {
    return [];
  }
}

/** Common codes, used when the runtime can't list every ISO 4217 code. */
const FALLBACK_CODES = [
  'AED',
  'AUD',
  'BRL',
  'CAD',
  'CHF',
  'CNY',
  'DKK',
  'EGP',
  'EUR',
  'GBP',
  'HKD',
  'INR',
  'JPY',
  'KES',
  'MXN',
  'MYR',
  'NGN',
  'NOK',
  'NZD',
  'PHP',
  'PKR',
  'SAR',
  'SEK',
  'SGD',
  'USD',
  'ZAR',
];

/** Name and symbol for an ISO code, from the browser's locale data ("Euro", "€"). */
export function describeCurrency(code: string, locale = 'en'): CurrencyInput {
  const c = code.toUpperCase();
  let name = c;
  let sign = c;
  try {
    name = new Intl.DisplayNames([locale], { type: 'currency' }).of(c) ?? c;
  } catch {
    /* keep the code */
  }
  try {
    sign =
      new Intl.NumberFormat(locale, { style: 'currency', currency: c, currencyDisplay: 'narrowSymbol' })
        .formatToParts(0)
        .find((p) => p.type === 'currency')?.value ?? c;
  } catch {
    /* keep the code */
  }
  return { code: c, name, sign };
}

/** Currencies that can still be added (ISO codes not already in the list), sorted by code. */
export function addableCurrencies(existing: readonly Currency[], locale = 'en'): CurrencyInput[] {
  const have = new Set(existing.map((c) => c.code));
  const codes = supportedCodes();
  return (codes.length ? codes : FALLBACK_CODES)
    .map((c) => c.toUpperCase())
    .filter((c) => /^[A-Z]{3}$/.test(c) && !have.has(c))
    .sort()
    .map((c) => describeCurrency(c, locale));
}

/** The currency a new account of this type is saved with: the picked one for cash/bank/card, else home (null). */
export function accountCurrency(accountType: string, picked: string, home: string): string | null {
  if (!accountTakesCurrency(accountType)) return null;
  const code = picked.trim().toUpperCase();
  return code && code !== home ? code : null;
}

/** The label for an account's currency in lists: its code, or home when the engine gave none. */
export const accountCurrencyLabel = (a: Pick<Account, 'currency'>, home: string) => a.currency || home;

// --- Slice 3: removing a currency the engine refuses (#129) ---------------------------------------------------

const USED_BY_TEXT: Record<string, string> = {
  'customers or vendors': 'customers or vendors',
  accounts: 'accounts',
  transactions: 'transactions',
};

/**
 * Plain message for a failed `DELETE /api/currencies/{code}`: CURRENCY_IN_USE names what still uses the currency
 * (payload `usedBy`: customers or vendors, accounts, transactions); the home currency can never go.
 */
export function removeCurrencyMessage(err: unknown, code: string): string {
  if (err instanceof ApiError) {
    if (err.codes.includes('CANNOT_DELETE_BASE_CURRENCY')) {
      return `${code} is your home currency, so it stays in the list.`;
    }
    if (err.codes.includes('CURRENCY_IN_USE')) {
      const payload = err.payloads['CURRENCY_IN_USE'] as { usedBy?: unknown } | undefined;
      const used = (Array.isArray(payload?.usedBy) ? payload.usedBy : [])
        .map((u) => USED_BY_TEXT[String(u)] ?? String(u))
        .filter(Boolean);
      const what = used.length ? used.join(' and ') : 'customers, vendors, accounts or transactions';
      return `${code} can’t be removed while ${what} use it.`;
    }
  }
  return errorMessage(err);
}
