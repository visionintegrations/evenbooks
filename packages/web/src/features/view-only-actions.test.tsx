import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { ToastProvider } from '@/components/ui/toast';
import type { Ability } from '@/lib/permissions';
import { WriteLockProvider } from '@/lib/write-lock';
import { AddScreenGate } from '@/lib/write-lock-gate';
import { resetMockBanking } from '@/mocks/banking';
import { adminAbilities, roleAbilities } from '@/test/predefined-roles';
import { BankTransactionsPage } from './banking/BankTransactionsPage';
import { BillsPage } from './bills/BillsPage';
import { ExpensesPage } from './expenses/ExpensesPage';
import { InvoicesPage } from './invoices/InvoicesPage';
import { AllSalesPage } from './transactions/AllSalesPage';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const OPEN_BILL = {
  id: '1',
  billNo: 'B-1',
  vendorId: '2',
  vendorName: 'Sample Vendor',
  billDate: '2026-12-01',
  dueDate: '2026-12-31',
  total: 5000,
  balance: 5000,
  paid: 0,
  open: true,
};

function show(ui: () => ReactNode, role: Ability[], url: string) {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: url, component: ui });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['abilities'], role);
  // The sample books have no bills.
  client.setQueryData(['bills', 'list'], [OPEN_BILL]);
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <WriteLockProvider pathname={url}>
          <RouterProvider router={router} />
        </WriteLockProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const readOnly = () => roleAbilities('read-only');

describe('money actions in lists', () => {
  beforeEach(() => resetMockBanking());

  const lists: [string, () => ReactNode, string, string][] = [
    ['bills', () => <BillsPage />, '/bills', 'Make payment'],
    ['expenses', () => <ExpensesPage />, '/expenses', 'Make payment'],
    ['invoices', () => <InvoicesPage />, '/invoices', 'Receive payment'],
    ['sales', () => <AllSalesPage />, '/sales', 'Receive payment'],
  ];

  // Text queries: role queries over these long tables are too slow in jsdom.
  it.each(lists)(
    'are offered to an admin on %s',
    async (_n, ui, url, name) => {
      show(ui, adminAbilities(), url);
      const found = await screen.findAllByText(name, { selector: 'a' }, { timeout: 10_000 });
      expect(found.length).toBeGreaterThan(0);
    },
    20_000,
  );

  it.each(lists)(
    'are not offered to Read-only on %s',
    async (_n, ui, url, name) => {
      show(ui, readOnly(), url);
      await screen.findAllByText(/^View(\/Edit)?$/, { selector: 'a, button' }, { timeout: 10_000 });
      expect(screen.queryByText(name, { selector: 'a' })).not.toBeInTheDocument();
    },
    20_000,
  );

  it('leaves Read-only only the details on a bank feed line', async () => {
    show(() => <BankTransactionsPage />, readOnly(), '/banking');
    const table = await screen.findByRole('table', { name: /review transactions/ });
    await within(table).findByText('CHECK 2214');
    expect(within(table).queryByRole('button', { name: /^(Add|Exclude)$/ })).not.toBeInTheDocument();
    expect(within(table).getAllByRole('button', { name: 'Open details' }).length).toBeGreaterThan(0);
  });
});

describe('add screens opened by their address', () => {
  const form = () => (
    <AddScreenGate>
      <label>
        Memo
        <input />
      </label>
    </AddScreenGate>
  );

  it.each(['/invoices/new', '/receive-payment', '/pay-bills'])(
    'tell Read-only it can’t add on %s',
    async (url) => {
      show(form, readOnly(), url);
      expect(await screen.findByRole('heading', { name: 'You can view but not add' })).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    },
  );

  it.each([
    ['/statements/new', readOnly],
    ['/invoices/5', readOnly],
    ['/invoices/new', adminAbilities],
  ] as const)('keep the form on %s', async (url, role) => {
    show(form, role(), url);
    expect(await screen.findByRole('textbox')).toBeInTheDocument();
  });
});
