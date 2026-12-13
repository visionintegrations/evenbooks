import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { q } from '@/data/queries';
import type { Capabilities, CustomerDetail } from '@/data/types';
import { mockSource } from '@/mocks/api';
import { CustomerFormSheet } from './CustomerFormSheet';
import { customerToForm } from './customer-schema';

// Radix measures popovers with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const capabilities = vi.fn<() => Promise<Capabilities>>();
const customer = vi.fn<(id: string) => Promise<CustomerDetail>>();

vi.mock('@/data/source', () => ({
  ds: () => ({
    capabilities,
    customer,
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
    customer.mockReset();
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

  it('keeps typed edits when the refetched customer profile becomes readable', async () => {
    capabilities.mockResolvedValue({ customerProfiles: true, customerProfilesUnavailable: false });
    const [first] = await mockSource.customers();
    if (!first) throw new Error('sample data has no customers');
    const saved = await mockSource.customer(first.id);
    const ok: CustomerDetail = {
      ...saved,
      profile: saved.profile && { ...saved.profile, creditLimit: 250_000 },
    };
    const unavailable: CustomerDetail = { ...saved, profile: null, profileStatus: 'unavailable' };
    // The refetch triggered by opening the sheet is slow: it answers only after the user has typed.
    let answer: (c: CustomerDetail) => void = () => {};
    customer.mockReturnValue(new Promise<CustomerDetail>((resolve) => (answer = resolve)));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(q.customer(saved.id).queryKey, unavailable);
    function Harness() {
      const { data } = useQuery(q.customer(saved.id));
      return <CustomerFormSheet open onOpenChange={() => {}} customer={data ?? null} />;
    }
    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <Harness />
        </ToastProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
    expect(screen.queryByLabelText('Credit limit')).not.toBeInTheDocument();
    const user = userEvent.setup();
    const email = screen.getByLabelText('Email');
    await user.clear(email);
    await user.type(email, 'typed@example.com');

    await waitFor(() => expect(customer).toHaveBeenCalled());
    answer(ok);

    const credit = await screen.findByLabelText('Credit limit');
    expect(credit).toHaveValue(customerToForm(ok).creditLimit);
    expect(screen.getByLabelText('Email')).toHaveValue('typed@example.com');
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
  });
});
