import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import type { Capabilities } from '@/data/types';
import { mockSource } from '@/mocks/api';
import { CustomerFormSheet } from './CustomerFormSheet';

// Radix measures popovers with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const capabilities = vi.fn<() => Promise<Capabilities>>();

vi.mock('@/data/source', () => ({
  ds: () => ({
    capabilities,
    paymentTerms: () => Promise.resolve([]),
    customers: () => Promise.resolve([]),
    baseCurrency: () => Promise.resolve('USD'),
  }),
}));

const UNAVAILABLE = /can’t be loaded right now/;

function renderSheet(client: QueryClient, open: boolean) {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CustomerFormSheet open={open} onOpenChange={() => {}} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('<CustomerFormSheet />', () => {
  beforeEach(() => {
    capabilities.mockReset();
  });

  it('retries capabilities when the sheet is reopened within the cache window', async () => {
    capabilities
      .mockResolvedValueOnce({ customerProfiles: false, customerProfilesUnavailable: true })
      .mockResolvedValue({ customerProfiles: true, customerProfilesUnavailable: false });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = renderSheet(client, true);
    expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
    expect(capabilities).toHaveBeenCalledTimes(1);

    const rerenderSheet = (open: boolean) =>
      rerender(
        <QueryClientProvider client={client}>
          <ToastProvider>
            <CustomerFormSheet open={open} onOpenChange={() => {}} />
          </ToastProvider>
        </QueryClientProvider>,
      );
    rerenderSheet(false);
    rerenderSheet(true);

    await waitFor(() => expect(capabilities).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument());
  });

  it('invalidates the edited customer when the sheet opens', async () => {
    capabilities.mockResolvedValue({ customerProfiles: true, customerProfilesUnavailable: false });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const [first] = await mockSource.customers();
    if (!first) throw new Error('sample data has no customers');
    const customer = await mockSource.customer(first.id);
    client.setQueryData(['customers', customer.id], customer);
    client.setQueryData(['customers', 'other'], { id: 'other' });

    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <CustomerFormSheet open onOpenChange={() => {}} customer={customer} />
        </ToastProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(client.getQueryState(['customers', customer.id])?.isInvalidated).toBe(true));
    expect(client.getQueryState(['customers', 'other'])?.isInvalidated).toBe(false);
  });
});
