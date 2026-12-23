import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { request } from '@/data/engine/http';
import { DEMO_SESSION, getSession, setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { SuspendedGate } from './SuspendedGate';

const API = { mode: 'api' as const, token: 'tok', organizationId: 'org-a', email: 'a@example.test' };
const ws = (id: string, name: string) => ({
  organization_id: id,
  is_ready: true,
  is_active: true,
  metadata: { name, base_currency: 'USD' },
});

function engine(suspended: boolean, workspaces = [ws('org-a', 'Alder Street Bakery')]) {
  return stubEngine((req) => {
    const path = new URL(req.url).pathname;
    if (path === '/api/workspaces') return { body: workspaces };
    if (suspended)
      return { status: 403, body: { errors: [{ type: 'COMPANY_SUSPENDED', message: 'suspended' }] } };
    return { body: { name: 'Alder Street Bakery', base_currency: 'USD' } };
  });
}

const page = () => (
  <SuspendedGate>
    <p>App content</p>
  </SuspendedGate>
);

describe('SuspendedGate', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('shows one plain page, not the app, for a suspended company', async () => {
    setSession(API);
    engine(true);
    renderRoute(page);
    expect(await screen.findByRole('heading', { name: 'This company is suspended' })).toBeInTheDocument();
    expect(screen.queryByText('App content')).not.toBeInTheDocument();
    expect(screen.getByText(/person who runs this server/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    // Only one company: nothing to switch to.
    expect(screen.queryByRole('list', { name: 'Your other companies' })).not.toBeInTheDocument();
  });

  it('offers the other companies and opens one', async () => {
    setSession(API);
    engine(true, [ws('org-a', 'Alder Street Bakery'), ws('org-b', 'Birch Lane Books')]);
    const user = userEvent.setup();
    renderRoute(page);
    const list = await screen.findByRole('list', { name: 'Your other companies' });
    expect(list).toHaveTextContent('Birch Lane Books');
    expect(list).not.toHaveTextContent('Alder Street Bakery');
    await user.click(screen.getByRole('button', { name: 'Open Birch Lane Books' }));
    await waitFor(() => expect(getSession()?.organizationId).toBe('org-b'));
  });

  it('signs out', async () => {
    setSession(API);
    engine(true);
    const user = userEvent.setup();
    renderRoute(page);
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(getSession()).toBeNull());
  });

  it('renders the app for a company that is not suspended', async () => {
    setSession(API);
    engine(false);
    renderRoute(page);
    expect(await screen.findByText('App content')).toBeInTheDocument();
    expect(screen.queryByText('This company is suspended')).not.toBeInTheDocument();
  });

  it('renders the app with sample data', async () => {
    setSession(DEMO_SESSION);
    renderRoute(page);
    expect(await screen.findByText('App content')).toBeInTheDocument();
  });

  const lost = { status: 403, body: { errors: [{ type: 'MEMBER_INACTIVE', message: 'deactivated' }] } };
  const two = [
    { ...ws('org-a', 'Alder Street Bakery'), is_access_deactivated: true },
    ws('org-b', 'Birch Lane Books'),
  ];

  it('says which company the person lost access to and offers the others, without signing out', async () => {
    setSession(API);
    stubEngine((req) => (new URL(req.url).pathname === '/api/workspaces' ? { body: two } : lost));
    const user = userEvent.setup();
    renderRoute(page);
    expect(
      await screen.findByRole('heading', { name: 'You no longer have access to Alder Street Bakery' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('App content')).not.toBeInTheDocument();
    expect(getSession()).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open Birch Lane Books' }));
    await waitFor(() => expect(getSession()?.organizationId).toBe('org-b'));
  });

  it('opens the app again with Try again once access is restored', async () => {
    setSession(API);
    let deactivated = true;
    stubEngine((req) => {
      if (new URL(req.url).pathname === '/api/workspaces') return { body: two };
      return deactivated ? lost : { body: { name: 'Alder Street Bakery' } };
    });
    const user = userEvent.setup();
    renderRoute(page);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    deactivated = false;
    await user.click(retry);
    expect(await screen.findByText('App content')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /You no longer have access/ })).not.toBeInTheDocument();
  });

  it('closes the app when any later request is refused that way', async () => {
    setSession(API);
    let deactivated = false;
    stubEngine((req) => {
      if (new URL(req.url).pathname === '/api/workspaces') return { body: two };
      return deactivated ? lost : { body: { name: 'Alder Street Bakery' } };
    });
    renderRoute(page);
    expect(await screen.findByText('App content')).toBeInTheDocument();
    deactivated = true;
    await request('GET', '/api/customers').catch(() => undefined);
    expect(await screen.findByRole('heading', { name: /You no longer have access/ })).toBeInTheDocument();
  });
});
