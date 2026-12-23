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

describe('the user’s own default company', () => {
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

  const engine = (refuse = false) => {
    let chosen = 'org-a';
    return stubEngine((req, body) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/workspaces')
        return {
          body: [
            row('org-a', 'Alder Street Bakery', { is_default: chosen === 'org-a' }),
            row('org-b', 'Birch Cafe', { is_default: chosen === 'org-b' }),
          ],
        };
      if (path === '/api/workspaces/default') {
        if (refuse) return { status: 409, body: { errors: [{ type: 'COMPANY_NOT_USABLE' }] } };
        chosen = (body as { organizationId: string }).organizationId;
        return { body: {} };
      }
      return undefined;
    });
  };
  const open = () => renderRoute(() => <SwitchCompanyPage />, { routePath: '/switch-company' });

  it('marks the default and lets another one be chosen', async () => {
    setSession(API);
    const calls = engine();
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Make Birch Cafe your default company' }));
    expect(
      await screen.findByRole('button', { name: 'Make Alder Street Bakery your default company' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make Birch Cafe your default company' })).toBeNull();
    expect(screen.getAllByText('Default')).toHaveLength(1);
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ organizationId: 'org-b' });
  });

  it('keeps focus in the row after its button has gone', async () => {
    setSession(API);
    engine();
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Make Birch Cafe your default company' }));
    await screen.findByRole('button', { name: 'Make Alder Street Bakery your default company' });
    const row = screen.getByText('Birch Cafe', { selector: 'li span' }).closest('li')!;
    await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
  });

  it('says what to do when the company can’t be used', async () => {
    setSession(API);
    engine(true);
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Make Birch Cafe your default company' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose another one');
  });
});
