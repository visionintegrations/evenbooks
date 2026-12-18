import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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
import { mockSource, resetMockState } from '@/mocks/api';
import { BillableSettingsSection } from './BillableSettingsSection';
import { SettingsChrome } from './SettingsChrome';
import { SettingsEditProvider } from './SettingsSection';

// The Radix checkbox measures itself inside a form with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <SettingsEditProvider>
          <BillableSettingsSection />
        </SettingsEditProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('<BillableSettingsSection /> on sample data (M7-3b)', () => {
  beforeEach(() => resetMockState());

  it('turns billable expenses on with a default markup and income account', async () => {
    const user = userEvent.setup();
    renderSection();
    expect(await screen.findByText('Off')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit Billable expenses' }));
    await user.click(screen.getByRole('checkbox', { name: 'Bill expenses on to customers' }));
    const markup = screen.getByLabelText('Default markup %');
    await user.clear(markup);
    await user.type(markup, '12.5');
    await user.selectOptions(await screen.findByLabelText('Income account'), 'Event services');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(await mockSource.billableSettings()).toEqual({
        enabled: true,
        defaultMarkupPercent: 12.5,
        incomeAccountId: 'inc1',
        markupAccountId: null,
      }),
    );
    expect(await screen.findByText('On')).toBeInTheDocument();
    expect(screen.getByText('12.5%')).toBeInTheDocument();
    expect(screen.getByText('Same as the income account')).toBeInTheDocument();
  });

  it('does not warn on Close when a typed value was put back', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const root = createRootRoute({ component: () => <Outlet /> });
    const layout = createRoute({ getParentRoute: () => root, id: 'sl', component: SettingsChrome });
    const page = createRoute({
      getParentRoute: () => layout,
      path: '/settings',
      component: () => (
        <SettingsEditProvider>
          <BillableSettingsSection />
        </SettingsEditProvider>
      ),
    });
    const home = createRoute({
      getParentRoute: () => root,
      path: '/dashboard',
      component: () => <p>Home</p>,
    });
    const router = createRouter({
      routeTree: root.addChildren([layout.addChildren([page]), home]),
      history: createMemoryHistory({ initialEntries: ['/settings'] }),
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Edit Billable expenses' }));
    const box = screen.getByRole('checkbox', { name: 'Bill expenses on to customers' });
    await user.click(box);
    await user.click(box);
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await screen.findByText('Home');
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('refuses a markup above 1000 %', async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole('button', { name: 'Edit Billable expenses' }));
    const markup = screen.getByLabelText('Default markup %');
    await user.clear(markup);
    await user.type(markup, '1500');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findAllByText('Enter a markup from 0 to 1000 %.')).not.toHaveLength(0);
    expect((await mockSource.billableSettings()).defaultMarkupPercent).toBe(0);
  });
});
