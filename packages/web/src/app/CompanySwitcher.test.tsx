import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEMO_SESSION, setSession } from '@/lib/auth/session';
import { SwitchCompanyPage } from '@/features/companies/SwitchCompanyPage';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { CompanySwitcher } from './CompanySwitcher';

const API = { mode: 'api' as const, token: 'tok', organizationId: 'org-a', email: 'a@example.test' };
const workspaces = () =>
  stubEngine((req) =>
    new URL(req.url).pathname === '/api/workspaces'
      ? {
          body: [
            {
              organization_id: 'org-a',
              is_ready: true,
              is_active: true,
              metadata: { name: 'Alder Street Bakery', base_currency: 'USD' },
            },
          ],
        }
      : undefined,
  );

describe('Add a company entry points (design/m8-create-company.md)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('the switcher item opens /companies/new for an engine session', async () => {
    setSession(API);
    workspaces();
    const user = userEvent.setup();
    const { router } = renderRoute(() => <CompanySwitcher />);
    await user.click(await screen.findByRole('button', { name: /Switch company/ }));
    const item = await screen.findByRole('menuitem', { name: 'Add a company…' });
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    await waitFor(() => expect(router.state.location.pathname).toBe('/companies/new'));
  });

  it('the switcher item is disabled with sample data', async () => {
    setSession(DEMO_SESSION);
    const user = userEvent.setup();
    renderRoute(() => <CompanySwitcher />);
    await user.click(await screen.findByRole('button', { name: /Switch company/ }));
    const item = await screen.findByRole('menuitem', { name: 'Add a company…' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
  });

  it('the Switch company page has an Add a company button for engine sessions only', async () => {
    setSession(API);
    workspaces();
    const user = userEvent.setup();
    const { router, unmount } = renderRoute(() => <SwitchCompanyPage />, { routePath: '/switch-company' });
    await user.click(await screen.findByRole('button', { name: 'Add a company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/companies/new'));
    unmount();

    setSession(DEMO_SESSION);
    renderRoute(() => <SwitchCompanyPage />, { routePath: '/switch-company' });
    expect(await screen.findByRole('button', { name: 'Add a company' })).toBeDisabled();
    expect(screen.getByText('Not available with sample data.')).toBeInTheDocument();
  });
});

describe('a company that deactivated the user', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  const row = (id: string, name: string, extra = {}) => ({
    organization_id: id,
    is_ready: true,
    is_active: true,
    metadata: { name },
    ...extra,
  });

  it('is listed as not available and cannot be opened', async () => {
    setSession(API);
    stubEngine((req) =>
      new URL(req.url).pathname === '/api/workspaces'
        ? {
            body: [
              row('org-a', 'Alder Street Bakery'),
              row('org-b', 'Birch Lane Books', { is_access_deactivated: true }),
            ],
          }
        : undefined,
    );
    const user = userEvent.setup();
    const { unmount } = renderRoute(() => <CompanySwitcher />);
    await user.click(await screen.findByRole('button', { name: /Switch company/ }));
    const item = await screen.findByRole('menuitem', { name: /Birch Lane Books/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('Not available');
    unmount();
    renderRoute(() => <SwitchCompanyPage />);
    expect(await screen.findByText('Not available')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Birch Lane Books' })).not.toBeInTheDocument();
  });
});
