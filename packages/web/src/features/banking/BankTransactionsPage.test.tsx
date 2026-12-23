import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { ToastProvider } from '@/components/ui/toast';
import { resetMockBanking } from '@/mocks/banking';
import { BankTransactionsPage } from './BankTransactionsPage';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function renderPage() {
  const root = createRootRoute();
  const banking = createRoute({
    getParentRoute: () => root,
    path: '/banking',
    component: BankTransactionsPage,
  });
  const stub = (path: string) => createRoute({ getParentRoute: () => root, path, component: () => null });
  const router = createRouter({
    routeTree: root.addChildren([banking, stub('/reconcile'), stub('/rules')]),
    history: createMemoryHistory({ initialEntries: ['/banking'] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('<BankTransactionsPage /> on sample data', () => {
  beforeEach(() => resetMockBanking());

  it('shows account cards and moves an excluded line to the Excluded tab', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByRole('tab', { name: /Business Checking/ })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: /review transactions/ });
    const row = (await within(table).findByText('CHECK 2214')).closest('tr')!;
    const reviewTab = screen.getByRole('tab', { name: /For review \((\d+)\)/ });
    const before = Number(/\((\d+)\)/.exec(reviewTab.textContent ?? '')?.[1]);
    expect(before).toBeGreaterThan(0);
    await user.click(within(row).getByRole('button', { name: 'View' }));
    const editor = await screen.findByRole('group', { name: 'Edit CHECK 2214' });
    await user.click(within(editor).getByRole('button', { name: 'Exclude' }));

    expect(await screen.findByRole('tab', { name: `For review (${before - 1})` })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Excluded \(2\)/ })).toBeInTheDocument();
  });

  it('does not carry column filters to another tab or bank account', async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await screen.findByRole('table', { name: /review transactions/ });
    await within(table).findByText('CHECK 2214');
    const filter = () => screen.getByLabelText<HTMLInputElement>('Filter Description');
    await user.type(filter(), 'check');
    await user.click(screen.getByRole('tab', { name: /Business Credit Card/ }));
    await waitFor(() => expect(filter().value).toBe(''));
    await user.type(filter(), 'a');
    await user.click(screen.getByRole('tab', { name: /Business Checking/ }));
    await waitFor(() => expect(filter().value).toBe(''));
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('accepts a rule suggestion in one click', async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await screen.findByRole('table', { name: /review transactions/ });
    const row = (await within(table).findByText('POS PURCHASE FUELSTOP #118 SPRINGFLD')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Add' }));
    await user.click(await screen.findByRole('tab', { name: /Categorized/ }));
    const done = await screen.findByRole('table', { name: /categorized transactions/ });
    expect(await within(done).findByText(/Expense · Vehicle expenses:Fuel/)).toBeInTheDocument();
  });

  it('requires a category before adding', async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await screen.findByRole('table', { name: /review transactions/ });
    const row = (await within(table).findByText('CHECK 2214')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Open details' }));
    const editor = await screen.findByRole('group', { name: 'Edit CHECK 2214' });
    await user.click(within(editor).getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a category.');
  });

  it('uploads a CSV file through mapping and review', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('tab', { name: /Business Checking/ });
    await user.click(screen.getByRole('button', { name: 'Upload from file' }));
    const csv = 'Posted,Details,Amount\n12/11/2026,NEW SUPPLIER,-42.10\n12/12/2026,NEW CLIENT,300.00\n';
    await user.upload(
      await screen.findByLabelText(/Bank file/),
      new File([csv], 'stmt.csv', { type: 'text/csv' }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByLabelText('Amount')).toHaveValue('Amount');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const review = await screen.findByRole('table', { name: 'Transactions to import' });
    expect(within(review).getByText('NEW SUPPLIER')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import 2' }));
    expect(await screen.findByText(/Imported 2 transactions/)).toBeInTheDocument();
    const table = screen.getByRole('table', { name: /review transactions/ });
    expect(await within(table).findByText('NEW CLIENT')).toBeInTheDocument();
  });

  it('maps Date / Description / Amount columns itself and goes straight to the review', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('tab', { name: /Business Checking/ });
    await user.click(screen.getByRole('button', { name: 'Upload from file' }));
    const csv = 'date,DESCRIPTION,Amount\n2026-12-11,ISO SUPPLIER,-12.00\n';
    await user.upload(
      await screen.findByLabelText(/Bank file/),
      new File([csv], 'iso.csv', { type: 'text/csv' }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const review = await screen.findByRole('table', { name: 'Transactions to import' });
    expect(within(review).getByText('ISO SUPPLIER')).toBeInTheDocument();
  });
});
