/**
 * M8-FX query definitions (design/m8-fx-multi-currency.md). Every multi-currency save invalidates `['fx']`.
 * Kept apart from `queries.ts` so the shared currency box on transaction forms (`components/ForeignCurrencyFields`)
 * does not depend on the whole query module.
 */
import { queryOptions } from '@tanstack/react-query';
import { ds } from './source';
import type { FxPaymentKind } from './types';

export const fxQ = {
  settings: () => queryOptions({ queryKey: ['fx', 'settings'], queryFn: () => ds().fxSettings() }),
  currencies: () => queryOptions({ queryKey: ['fx', 'currencies'], queryFn: () => ds().currencies() }),
  rates: () => queryOptions({ queryKey: ['fx', 'rates'], queryFn: () => ds().exchangeRates() }),
  /** fx-3b: the default rate for a currency on a date (null = none stored: the user enters one). */
  resolve: (code: string, date: string) =>
    queryOptions({
      queryKey: ['fx', 'resolve', code.toUpperCase(), date],
      queryFn: () => ds().resolveExchangeRate(code, date),
      enabled: Boolean(code && date),
      staleTime: 30_000,
    }),
  /**
   * fx-3b: open invoices / bills with their currency and home due amount. Keyed under `invoices` / `bills` so a
   * payment save (SALES_KEYS / PURCHASE_KEYS) refreshes it.
   */
  openDocuments: (kind: FxPaymentKind, opts: { contactId?: string; currency?: string }) =>
    queryOptions({
      queryKey: [
        kind === 'receive' ? 'invoices' : 'bills',
        'fx-open',
        opts.contactId ?? '',
        opts.currency ?? '',
      ],
      queryFn: () => ds().fxOpenDocuments(kind, opts),
    }),
};
