/**
 * M8-FX query definitions (design/m8-fx-multi-currency.md). Every multi-currency save invalidates `['fx']`.
 * Kept apart from `queries.ts` so the shared currency box on transaction forms (`components/ForeignCurrencyFields`)
 * does not depend on the whole query module.
 */
import { queryOptions } from '@tanstack/react-query';
import { ds } from './source';

export const fxQ = {
  settings: () => queryOptions({ queryKey: ['fx', 'settings'], queryFn: () => ds().fxSettings() }),
  currencies: () => queryOptions({ queryKey: ['fx', 'currencies'], queryFn: () => ds().currencies() }),
  rates: () => queryOptions({ queryKey: ['fx', 'rates'], queryFn: () => ds().exchangeRates() }),
};
