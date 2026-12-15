/**
 * M8-FX slice 2 on the engine (design/m8-fx-multi-currency.md, "Slice 2 web"): the multi-currency switch
 * (`/api/ob/fx/settings`), the company's currencies (`/api/currencies`) and stored exchange rates
 * (`/api/ob/fx/rates`). The wire is snake_case; `request` camelises responses. Rates travel as decimal strings
 * both ways and are never turned into floats here.
 */
import { ApiError } from '@/lib/api/errors';
import { bool } from '@/lib/api/normalize';
import type { Currency, CurrencyInput, ExchangeRate, ExchangeRateInput, FxSettings } from '../types';
import { canonicalRate, rateFromNumber } from '@/lib/fx';
import { request } from './http';

interface RawSettings {
  enabled?: boolean | number | string | null;
  baseCurrency?: string | null;
  inUse?: boolean | number | null;
  feedConfigured?: boolean | number | null;
}

/** The switch, or null when the engine has no FX module (404). */
export async function getFxSettings(): Promise<FxSettings | null> {
  try {
    const s = await request<RawSettings>('GET', '/api/ob/fx/settings');
    return mapSettings(s);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

const mapSettings = (s: RawSettings): FxSettings => ({
  enabled: bool(s.enabled),
  baseCurrency: s.baseCurrency ?? '',
  inUse: bool(s.inUse ?? false),
  feedConfigured: bool(s.feedConfigured ?? false),
});

export async function enableMultiCurrency(): Promise<FxSettings> {
  return mapSettings(await request<RawSettings>('POST', '/api/ob/fx/settings/enable'));
}

interface RawCurrency {
  id?: number;
  currencyCode: string;
  currencyName?: string | null;
  currencySign?: string | null;
  isBaseCurrency?: boolean | number | null;
}

const mapCurrency = (c: RawCurrency): Currency => ({
  code: c.currencyCode,
  name: c.currencyName ?? c.currencyCode,
  sign: c.currencySign ?? '',
  isHome: bool(c.isBaseCurrency ?? false),
});

export async function listCurrencies(): Promise<Currency[]> {
  const res = await request<RawCurrency[] | { data?: RawCurrency[] }>('GET', '/api/currencies');
  const rows = Array.isArray(res) ? res : (res.data ?? []);
  return rows.map(mapCurrency);
}

export async function addCurrency(input: CurrencyInput): Promise<void> {
  await request('POST', '/api/currencies', {
    body: {
      currencyCode: input.code.toUpperCase(),
      currencyName: input.name.trim() || input.code.toUpperCase(),
      currencySign: input.sign.trim() || input.code.toUpperCase(),
    },
  });
}

export async function removeCurrency(code: string): Promise<void> {
  await request('DELETE', '/api/currencies/{code}', { path: { code } });
}

interface RawRate {
  id: number;
  currencyCode: string;
  date: string;
  rate: string | number;
  source?: 'manual' | 'feed' | null;
}

const mapRate = (r: RawRate): ExchangeRate => ({
  id: String(r.id),
  currencyCode: r.currencyCode,
  date: String(r.date).slice(0, 10),
  // The engine answers with its DECIMAL(19,9) string ("1.100000000"); fields and labels show "1.1".
  rate: canonicalRate(r.rate) ?? String(r.rate),
  source: r.source === 'feed' ? 'feed' : 'manual',
});

/** Every stored rate (the screens filter per currency). */
export async function listExchangeRates(): Promise<ExchangeRate[]> {
  const res = await request<{ data: RawRate[] }>('GET', '/api/ob/fx/rates');
  return (res.data ?? []).map(mapRate);
}

export async function saveExchangeRate(id: string | null, input: ExchangeRateInput): Promise<ExchangeRate> {
  const saved = id
    ? await request<RawRate>('PUT', '/api/ob/fx/rates/{id}', {
        path: { id },
        body: { date: input.date, rate: input.rate },
      })
    : await request<RawRate>('POST', '/api/ob/fx/rates', {
        body: { currencyCode: input.currencyCode.toUpperCase(), date: input.date, rate: input.rate },
      });
  return mapRate(saved);
}

export async function deleteExchangeRate(id: string): Promise<void> {
  await request('DELETE', '/api/ob/fx/rates/{id}', { path: { id } });
}

/**
 * Slice 3: the operator's rate feed (only offered when `feedConfigured`). Asks for 1 `code` in `home`; the
 * engine answers a JSON number, returned here as a decimal string (at most 9 decimals). Nothing is stored.
 */
export async function latestFeedRate(code: string, home: string): Promise<string> {
  const res = await request<{ exchangeRate?: number | string }>('GET', '/api/exchange-rates/latest', {
    query: { from_currency: code.toUpperCase(), to_currency: home.toUpperCase() },
  });
  const rate = rateFromNumber(res.exchangeRate);
  if (!rate) throw new ApiError('The rate feed gave no usable rate. Enter the rate yourself.', 502);
  return rate;
}
