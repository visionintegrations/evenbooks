// MOCK DATA. Multi-currency for "Explore with sample data" (M8-FX slice 2): kept in memory, never sent anywhere.
// Starts with multi-currency off and the engine's seeded currencies. The engine is the source of truth.
import type { DataSource } from '@/data/source';
import type { Currency, ExchangeRate, FxSettings } from '@/data/types';
import { parseApiError } from '@/lib/api/errors';

const latency = <T>(value: T, ms = 60): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

const fail = (type: string, status = 400) => Promise.reject(parseApiError(status, { errors: [{ type }] }));

const seedCurrencies = (): Currency[] => [
  { code: 'USD', name: 'US Dollar', sign: '$', isHome: true },
  { code: 'CAD', name: 'Canadian Dollar', sign: '$', isHome: false },
  { code: 'EUR', name: 'Euro', sign: '€', isHome: false },
  { code: 'GBP', name: 'British Pound', sign: '£', isHome: false },
];

let settings: FxSettings = { enabled: false, baseCurrency: 'USD', inUse: false };
let currencies = seedCurrencies();
let rates: ExchangeRate[] = [];
let seq = 1;

export function resetFxMock(): void {
  settings = { enabled: false, baseCurrency: 'USD', inUse: false };
  currencies = seedCurrencies();
  rates = [];
  seq = 1;
}

export const fxMock: Pick<
  DataSource,
  | 'fxSettings'
  | 'enableMultiCurrency'
  | 'currencies'
  | 'addCurrency'
  | 'removeCurrency'
  | 'exchangeRates'
  | 'saveExchangeRate'
  | 'deleteExchangeRate'
  | 'latestFeedRate'
> = {
  fxSettings: () => latency(settings),
  enableMultiCurrency: () => {
    settings = { ...settings, enabled: true };
    return latency(settings);
  },
  currencies: () => latency(currencies),
  addCurrency: (input) => {
    const code = input.code.toUpperCase();
    if (currencies.some((c) => c.code === code)) return fail('CURRENCY_CODE_EXISTS');
    currencies = [...currencies, { code, name: input.name, sign: input.sign, isHome: false }];
    return latency(undefined);
  },
  removeCurrency: (code) => {
    if (code === settings.baseCurrency) return fail('CANNOT_DELETE_BASE_CURRENCY');
    currencies = currencies.filter((c) => c.code !== code);
    return latency(undefined);
  },
  exchangeRates: () => latency(rates),
  saveExchangeRate: (id, input) => {
    const code = (id ? rates.find((r) => r.id === id)?.currencyCode : input.currencyCode)?.toUpperCase();
    if (!code) return fail('EXCHANGE_RATE_NOT_FOUND', 404);
    if (code === settings.baseCurrency) return fail('EXCHANGE_RATE_HOME_CURRENCY');
    if (rates.some((r) => r.currencyCode === code && r.date === input.date && r.id !== id)) {
      return fail('EXCHANGE_RATE_EXISTS');
    }
    const row: ExchangeRate = {
      id: id ?? `r${seq++}`,
      currencyCode: code,
      date: input.date,
      rate: input.rate,
      source: 'manual',
    };
    rates = id ? rates.map((r) => (r.id === id ? row : r)) : [...rates, row];
    return latency(row);
  },
  deleteExchangeRate: (id) => {
    rates = rates.filter((r) => r.id !== id);
    return latency(undefined);
  },
  // Sample data has no rate feed (`feedConfigured` is never true), so this is never offered.
  latestFeedRate: () => fail('EXCHANGE_RATE_FEED_UNAVAILABLE'),
};
