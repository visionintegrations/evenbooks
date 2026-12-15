import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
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
import { mockSource } from '@/mocks/api';
import { InvoiceEditPage } from './InvoiceFormPage';

// Radix measures popovers with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function renderInvoice(id: string) {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/invoices/$id', component: InvoiceEditPage }),
      createRoute({ getParentRoute: () => rootRoute, path: '$', component: () => <p>Navigated away</p> }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/invoices/${id}`] }),
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('<InvoiceEditPage /> bad-debt write-off (sample data)', () => {
  it('writes off an open invoice from More, shows "Written off", then cancels it', async () => {
    const open = (await mockSource.invoices()).find((i) => i.balance > 0 && i.delivered)!;
    const user = userEvent.setup();
    renderInvoice(open.id);

    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Write off' }));
    const dialog = await screen.findByRole('dialog', { name: 'Write off invoice' });
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Expense account')).toHaveDisplayValue(/Bad debt/),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Write off' }));

    const badge = await screen.findByTestId('invoice-written-off');
    expect(badge).toHaveTextContent(/Written off \$[\d,]+\.\d{2}/);
    expect((await mockSource.invoice(open.id)).balance).toBe(0);
    expect(screen.queryByRole('link', { name: 'Receive payment' })).not.toBeInTheDocument();

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: 'Write off' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('menuitem', { name: 'Cancel write-off' }));
    await waitFor(() => expect(screen.queryByTestId('invoice-written-off')).not.toBeInTheDocument());
    expect((await mockSource.invoice(open.id)).balance).toBe(open.balance);
  });
});
