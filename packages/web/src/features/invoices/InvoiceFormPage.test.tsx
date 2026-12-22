import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { ToastProvider } from '@/components/ui/toast';
import { customFieldsSample } from '@/features/custom-fields/mocks';
import { q } from '@/data/queries';
import { CUSTOMERS } from '@/mocks/fixtures/customers';
import { InvoiceEditPage, InvoiceFormPage } from './InvoiceFormPage';

// Radix measures popovers with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// Validation is covered by the invoice schema tests; here every submit is valid.
vi.mock('@hookform/resolvers/zod', () => ({
  zodResolver: () => async (values: unknown) => ({ values, errors: {} }),
}));

function renderInvoiceRoutes() {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const routes = [
    createRoute({ getParentRoute: () => rootRoute, path: '/invoices/new', component: InvoiceFormPage }),
    createRoute({ getParentRoute: () => rootRoute, path: '/invoices/$id', component: InvoiceEditPage }),
    createRoute({ getParentRoute: () => rootRoute, path: '$', component: () => <p>Navigated away</p> }),
  ];
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/invoices/new'] }),
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return router;
}

describe('<InvoiceFormPage /> custom fields', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    vi.spyOn(customFieldsSample, 'putValues').mockRejectedValueOnce(new Error('Server down'));
  });

  it('opens the saved invoice with the typed values and the retry banner when the value save fails', async () => {
    const user = userEvent.setup();
    const router = renderInvoiceRoutes();
    await user.type(await screen.findByLabelText('Crew lead'), 'Dana');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/invoices\/(?!new)/));
    const block = await screen.findByRole('region', { name: 'Custom fields' });
    expect(within(block).getByRole('alert')).toHaveTextContent('Custom fields were not saved: Server down');
    expect(within(block).getByLabelText('Crew lead')).toHaveValue('Dana');

    await user.click(within(block).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(within(block).queryByRole('alert')).not.toBeInTheDocument());
    const id = router.state.location.pathname.split('/')[2]!;
    expect(
      (await customFieldsSample.getValues('SaleInvoice', id)).find((f) => f.name === 'Crew lead')?.value,
    ).toBe('Dana');
  });

  it.each([
    ['close', 'Save and close'],
    ['new', 'Save and new'],
  ])('does not leave the form on "%s" when the value save fails', async (action, label) => {
    localStorage.setItem('evenbooks.invoice.saveAction', JSON.stringify(action));
    const user = userEvent.setup();
    const router = renderInvoiceRoutes();
    await user.type(await screen.findByLabelText('Crew lead'), 'Robin');
    await user.click(screen.getByRole('button', { name: label }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/invoices\/(?!new)/));
    const block = await screen.findByRole('region', { name: 'Custom fields' });
    expect(within(block).getByRole('alert')).toHaveTextContent('Custom fields were not saved: Server down');
    expect(within(block).getByLabelText('Crew lead')).toHaveValue('Robin');
  });
});

describe('<InvoiceFormPage /> payment terms', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('starts a new invoice on Net 30, due 30 days after its date', async () => {
    renderInvoiceRoutes();
    const terms = await screen.findByLabelText('Terms');
    expect(terms).toHaveDisplayValue('Net 30');
    const date = (label: string) => new Date((screen.getByLabelText(label) as HTMLInputElement).value);
    expect(Math.round((date('Due date').getTime() - date('Invoice date').getTime()) / 86_400_000)).toBe(30);
  });
});

describe('<InvoiceFormPage /> payment terms on a saved invoice', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('keeps the terms and due date when the customer is changed', async () => {
    const user = userEvent.setup();
    const router = renderInvoiceRoutes();
    await screen.findByLabelText('Terms');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/invoices\/(?!new)/));
    await screen.findByRole('region', { name: 'Custom fields' });

    const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
    const dueDate = value('Due date');
    const termId = value('Terms');
    // A customer whose own terms are not Net 30.
    const other = CUSTOMERS.find((c) => c.termId === 'net_60')!;
    const lookup = vi.spyOn(q, 'customer');
    await user.click(screen.getByRole('combobox', { name: 'Customer' }));
    await user.click(await screen.findByRole('option', { name: new RegExp(other.displayName) }));
    await waitFor(() => expect(lookup).toHaveBeenCalledWith(other.id));
    // Let the lookup resolve and the form apply what it returns.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));

    expect(screen.getByRole('combobox', { name: 'Customer' })).toHaveValue(other.displayName);
    expect(value('Terms')).toBe(termId);
    expect(value('Due date')).toBe(dueDate);
  });
});
