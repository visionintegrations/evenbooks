import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { ShortcutProvider } from '@/lib/shortcuts/provider';
import { ShellStateProvider } from './shell-state';
import { NewMenu } from './NewMenu';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useShell } from './shell-state';

function Harness() {
  const { setNewMenuOpen } = useShell();
  useShortcutHandler('open-new-menu', () => setNewMenuOpen(true));
  return <NewMenu />;
}

function renderMenu() {
  const rootRoute = createRootRoute({
    component: () => (
      <ShortcutProvider>
        <ShellStateProvider>
          <Harness />
        </ShellStateProvider>
      </ShortcutProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe('<NewMenu />', () => {
  it('opens on click with the four column headings and toggles Show more / Show less', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(await screen.findByRole('button', { name: /new/i }));
    for (const h of ['Customers', 'Vendors', 'Employees', 'Other']) {
      expect(screen.getByRole('heading', { name: h })).toBeInTheDocument();
    }
    expect(screen.queryByRole('link', { name: /Refund receipt/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByRole('link', { name: /Refund receipt/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('evenbooks.newMenu.full') ?? 'false')).toBe(true);
  });

  it('opens with Ctrl+Alt+N', async () => {
    const user = userEvent.setup();
    renderMenu();
    await screen.findByRole('button', { name: /new/i });
    await user.keyboard('{Control>}{Alt>}n{/Alt}{/Control}');
    expect(await screen.findByRole('heading', { name: 'Vendors' })).toBeInTheDocument();
  });
});
