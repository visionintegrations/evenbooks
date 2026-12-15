import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
import { getSession, setSession } from '@/lib/auth/session';
import { saveChallenge } from '@/lib/auth/two-step';
import { stubEngine } from '@/test/stub-engine';
import { VerifyPage } from './TwoStepSigninPages';

function renderVerify() {
  const root = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/login/verify', component: VerifyPage }),
      createRoute({ getParentRoute: () => root, path: '/dashboard', component: () => <p>Dashboard page</p> }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/login/verify'] }),
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('second step begun by Google (G37)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
    sessionStorage.clear();
  });

  it('reads the email from the account before storing the session', async () => {
    saveChallenge({
      purpose: 'verify',
      token: 'ch-g',
      expiresAt: Date.now() + 60_000,
      methods: ['totp'],
      email: '',
    });
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/auth/signin/2fa') {
        return { body: { access_token: 'tok-g', organization_id: 'org-g', tenant_id: 1, user_id: 2 } };
      }
      if (path === '/api/auth/account') return { body: { id: 2, email: 'pat@example.com' } };
      return undefined;
    });
    const user = userEvent.setup();
    renderVerify();
    await user.type(await screen.findByLabelText('6-digit code'), '123456');
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(getSession()).toMatchObject({ token: 'tok-g', organizationId: 'org-g', email: 'pat@example.com' });
    expect(calls.map((c) => c.path)).toEqual(['/api/auth/signin/2fa', '/api/auth/account']);
  });
});
