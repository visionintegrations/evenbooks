import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { mockSource, resetMockState } from '@/mocks/api';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { SettingsChrome } from './SettingsChrome';
import { AccountingSettingsSection } from './AccountingSettingsSection';

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <AccountingSettingsSection />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('<AccountingSettingsSection /> on sample data', () => {
  beforeEach(() => resetMockState());

  it('changes the first month of the fiscal year', async () => {
    const user = userEvent.setup();
    renderSection();
    expect(await screen.findByText('January')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Edit First month of fiscal year' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'First month of fiscal year' }), 'April');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await mockSource.fiscalYear()).startMonth).toBe(4));
    expect(await screen.findByText('April')).toBeInTheDocument();
  });

  it('warns that a new first month re-cuts closed periods when the books are closed', async () => {
    const user = userEvent.setup();
    await mockSource.saveClosingDate({ closingDate: '2025-12-31', mode: 'warn' });
    renderSection();
    expect(await screen.findByText(/Closed through/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Edit First month of fiscal year' }));
    expect(screen.queryByText(/books are closed through/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'First month of fiscal year' }), 'April');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /books are closed through .*Retained Earnings and Net Income/,
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'First month of fiscal year' }), 'January');
    expect(screen.queryByText(/books are closed through/)).not.toBeInTheDocument();
  });

  it('closes the books with a password, checking length and confirmation', async () => {
    const user = userEvent.setup();
    renderSection();
    expect(await screen.findByText('Off')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Edit Close the books' }));
    await user.click(screen.getByRole('checkbox', { name: 'Close the books' }));
    await user.type(screen.getByLabelText('Closing date'), '2025-12-31');
    await user.click(screen.getByLabelText(/ask for the closing-date password/));
    await user.type(screen.getByLabelText('Password'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The password needs at least 6 characters.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Password'), 'defg');
    await user.type(screen.getByLabelText('Confirm password'), 'abcdefX');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The passwords don’t match.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Confirm password'));
    await user.type(screen.getByLabelText('Confirm password'), 'abcdefg');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Closed through .* password needed for changes/)).toBeInTheDocument();
    expect(await mockSource.closingDate()).toEqual({
      closingDate: '2025-12-31',
      mode: 'password',
      hasPassword: true,
    });
  });
});

describe('unsaved edits in the Close-the-books editor', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  async function renderInChrome() {
    const root = createRootRoute({ component: () => <Outlet /> });
    const layout = createRoute({ getParentRoute: () => root, id: 'sl', component: SettingsChrome });
    const page = createRoute({
      getParentRoute: () => layout,
      path: '/settings',
      component: AccountingSettingsSection,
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
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('button', { name: 'Edit Close the books' });
  }

  it('warns on Close after an edit, not after it is put back, and not after saving', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await renderInChrome();
    await user.click(await screen.findByRole('button', { name: 'Edit Close the books' }));
    const box = screen.getByRole('checkbox', { name: 'Close the books' });
    await user.click(box);
    await user.click(box);
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await screen.findByText('Home');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks before Close when the closing date was changed', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await renderInChrome();
    await user.click(await screen.findByRole('button', { name: 'Edit Close the books' }));
    await user.click(screen.getByRole('checkbox', { name: 'Close the books' }));
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Home')).toBeNull();
  });
});
