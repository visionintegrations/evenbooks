import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExchangeRate, FxSettings } from '@/data/types';
import { rateOnDate } from '@/features/currencies/doc-fx';
import { ForeignCurrencyFields, useDocumentFx, type DocumentFx } from './ForeignCurrencyFields';

let settings: FxSettings | null = null;
let rates: ExchangeRate[] = [];
vi.mock('@/data/source', () => ({
  ds: () => ({
    fxSettings: async () => settings,
    exchangeRates: async () => rates,
    resolveExchangeRate: async (code: string, date: string) => rateOnDate(rates, code, date),
    latestFeedRate: async () => '1.2345',
  }),
}));

let last: DocumentFx | null = null;
function Harness(props: { currency: string; date: string; savedRate?: string }) {
  const fx = useDocumentFx(props);
  last = fx;
  return <ForeignCurrencyFields fx={fx} total={10000} />;
}
const renderWith = (props: { currency: string; date: string; savedRate?: string }) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Harness {...props} />
    </QueryClientProvider>,
  );

describe('ForeignCurrencyFields', () => {
  afterEach(() => {
    settings = null;
    rates = [];
    last = null;
  });

  it('renders nothing and sends nothing while multi-currency is off', async () => {
    settings = { enabled: false, baseCurrency: 'USD', inUse: false };
    const { container } = renderWith({ currency: 'EUR', date: '2026-12-10' });
    await waitFor(() => expect(last).not.toBeNull());
    expect(container).toBeEmptyDOMElement();
    expect(last!.input).toEqual({});
    expect(last!.problem).toBeNull();
  });

  it('renders nothing for a home-currency contact', async () => {
    settings = { enabled: true, baseCurrency: 'USD', inUse: true };
    const { container } = renderWith({ currency: 'USD', date: '2026-12-10' });
    await waitFor(() => expect(last).not.toBeNull());
    expect(container).toBeEmptyDOMElement();
    expect(last!.input).toEqual({});
  });

  it('defaults the rate from the stored rates and shows both totals', async () => {
    settings = { enabled: true, baseCurrency: 'USD', inUse: true, feedConfigured: true };
    rates = [
      { id: '1', currencyCode: 'EUR', date: '2026-12-01', rate: '1.1', source: 'manual' },
      { id: '2', currencyCode: 'EUR', date: '2026-12-20', rate: '1.3', source: 'manual' },
    ];
    renderWith({ currency: 'EUR', date: '2026-12-10' });
    await waitFor(() => expect(screen.getByLabelText('Exchange rate')).toHaveValue('1.1'));
    expect(screen.getByTestId('foreign-total')).toHaveTextContent('100.00');
    expect(screen.getByTestId('home-total')).toHaveTextContent('$110.00');
    expect(last!.input).toEqual({ exchangeRate: '1.1' });

    fireEvent.change(screen.getByLabelText('Exchange rate'), { target: { value: '1.25' } });
    expect(last!.input).toEqual({ exchangeRate: '1.25' });
    fireEvent.click(screen.getByRole('button', { name: 'Get latest rate' }));
    await waitFor(() => expect(screen.getByLabelText('Exchange rate')).toHaveValue('1.2345'));
  });

  it('reset (Save and new) forgets a typed rate and follows the stored rates again', async () => {
    settings = { enabled: true, baseCurrency: 'USD', inUse: true };
    rates = [
      { id: '1', currencyCode: 'EUR', date: '2026-12-01', rate: '1.1', source: 'manual' },
      { id: '2', currencyCode: 'EUR', date: '2026-12-20', rate: '1.3', source: 'manual' },
    ];
    const view = renderWith({ currency: 'EUR', date: '2026-12-10' });
    await waitFor(() => expect(screen.getByLabelText('Exchange rate')).toHaveValue('1.1'));
    fireEvent.change(screen.getByLabelText('Exchange rate'), { target: { value: '1.25' } });
    act(() => last!.reset());
    await waitFor(() => expect(screen.getByLabelText('Exchange rate')).toHaveValue('1.1'));
    // Untouched again: a new date takes that date's stored rate.
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <Harness currency="EUR" date="2026-12-21" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText('Exchange rate')).toHaveValue('1.3'));
  });

  it('keeps the stored rate in edit mode and asks for a rate when none is stored', async () => {
    settings = { enabled: true, baseCurrency: 'USD', inUse: true };
    rates = [{ id: '1', currencyCode: 'EUR', date: '2026-12-01', rate: '1.1', source: 'manual' }];
    renderWith({ currency: 'EUR', date: '2026-12-10', savedRate: '1.05' });
    await waitFor(() => expect(screen.getByLabelText('Exchange rate')).toHaveValue('1.05'));
    expect(screen.queryByRole('button', { name: 'Get latest rate' })).toBeNull();
    expect(last!.input).toEqual({ exchangeRate: '1.05' });
  });

  it('blocks Save for a foreign document without any stored rate', async () => {
    settings = { enabled: true, baseCurrency: 'USD', inUse: true };
    renderWith({ currency: 'GBP', date: '2026-12-10' });
    await waitFor(() => expect(screen.getByTestId('document-currency')).toHaveTextContent('GBP'));
    expect(last!.problem).toBe('Enter the exchange rate for GBP.');
    expect(last!.input).toEqual({});
  });
});
