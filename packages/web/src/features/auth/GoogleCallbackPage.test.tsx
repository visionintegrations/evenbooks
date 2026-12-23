import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useSearch,
} from '@tanstack/react-router';
import { markGoogleSigninStarted, PENDING_MAX_AGE_MS } from '@/lib/auth/google';
import { DEMO_SESSION, getSession, setSession } from '@/lib/auth/session';
import { clearChallenge, loadChallenge } from '@/lib/auth/two-step';
import { stubEngine } from '@/test/stub-engine';
import { GoogleCallbackPage } from './GoogleCallbackPage';

function LoginStub() {
  const search = useSearch({ strict: false }) as { error?: string };
  return <p>Sign-in page {search.error}</p>;
}

function renderAt(url: string) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const routes = [
    createRoute({ getParentRoute: () => root, path: '/auth/google/callback', component: GoogleCallbackPage }),
    createRoute({ getParentRoute: () => root, path: '/login', component: LoginStub }),
    createRoute({ getParentRoute: () => root, path: '/login/verify', component: () => <p>Code page</p> }),
    createRoute({ getParentRoute: () => root, path: '/login/setup', component: () => <p>Setup page</p> }),
    createRoute({ getParentRoute: () => root, path: '/dashboard', component: () => <p>Dashboard page</p> }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/** Every history entry the page left behind must be free of the token. */
const expectNoSecretsInHistory = (router: ReturnType<typeof renderAt>) => {
  expect(router.history.length).toBe(1);
  expect(router.history.location.href).not.toMatch(/token|challenge/);
};

describe('<GoogleCallbackPage /> (G37)', () => {
  beforeEach(() => setSession(null)); // a signed-out page
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
    clearChallenge();
    sessionStorage.clear();
  });

  it('signs in with the token from the fragment, reading the email from the account', async () => {
    markGoogleSigninStarted();
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/auth/account'
        ? { body: { id: 2, email: 'pat@example.com', first_name: 'Pat' } }
        : undefined,
    );
    const router = renderAt('/auth/google/callback#token=jwt-1&user_id=2&tenant_id=5&organization_id=org-1');
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(getSession()).toEqual({
      mode: 'api',
      token: 'jwt-1',
      organizationId: 'org-1',
      tenantId: 5,
      userId: 2,
      email: 'pat@example.com',
    });
    expect(calls.map((c) => c.path)).toEqual(['/api/auth/account']);
    expectNoSecretsInHistory(router);
  });

  it('hands a challenge to the code page without signing in', async () => {
    markGoogleSigninStarted();
    const calls = stubEngine(() => undefined);
    const router = renderAt(
      '/auth/google/callback#challenge_token=ch-9&purpose=verify&expires_in=300&methods=totp%2Crecovery_code&default_method=totp',
    );
    expect(await screen.findByText('Code page')).toBeInTheDocument();
    expect(getSession()).toBeNull();
    expect(loadChallenge()).toMatchObject({
      token: 'ch-9',
      purpose: 'verify',
      methods: ['totp', 'recovery_code'],
      email: '',
    });
    expect(calls).toHaveLength(0);
    expectNoSecretsInHistory(router);
  });

  it('sends a required-setup challenge to the setup page', async () => {
    markGoogleSigninStarted();
    stubEngine(() => undefined);
    renderAt('/auth/google/callback#challenge_token=ch-3&purpose=setup&expires_in=600&methods=totp');
    expect(await screen.findByText('Setup page')).toBeInTheDocument();
    expect(loadChallenge()).toMatchObject({ token: 'ch-3', purpose: 'setup' });
  });

  it('returns to sign-in with the error code, or the generic one when nothing usable arrived', async () => {
    stubEngine(() => undefined);
    renderAt('/auth/google/callback?error=access_denied');
    expect(await screen.findByText('Sign-in page access_denied')).toBeInTheDocument();
    expect(getSession()).toBeNull();
  });

  it('returns to sign-in with the generic code for an empty callback', async () => {
    stubEngine(() => undefined);
    renderAt('/auth/google/callback');
    expect(await screen.findByText('Sign-in page google_auth_failed')).toBeInTheDocument();
  });

  it('does not sign in when the account cannot be read with the token', async () => {
    markGoogleSigninStarted();
    stubEngine(() => ({ status: 401, body: { message: 'Unauthorized' } }));
    const router = renderAt('/auth/google/callback#token=bad&organization_id=org-1');
    expect(await screen.findByText('Sign-in page google_auth_failed')).toBeInTheDocument();
    expect(getSession()).toBeNull();
    expectNoSecretsInHistory(router);
  });

  it('keeps nothing from a callback this tab did not start', async () => {
    const calls = stubEngine(() => undefined);
    const router = renderAt('/auth/google/callback#token=jwt-x&organization_id=org-1');
    expect(await screen.findByText('Sign-in page google_signin_not_started')).toBeInTheDocument();
    expect(getSession()).toBeNull();
    expect(calls).toHaveLength(0);
    expectNoSecretsInHistory(router);
  });

  it('keeps nothing from a sign-in started more than 10 minutes ago', async () => {
    markGoogleSigninStarted(Date.now() - PENDING_MAX_AGE_MS - 1);
    stubEngine(() => undefined);
    renderAt('/auth/google/callback#challenge_token=ch-old&purpose=verify');
    expect(await screen.findByText('Sign-in page google_signin_not_started')).toBeInTheDocument();
    expect(loadChallenge()).toBeNull();
  });

  it('accepts a sign-in this tab started once, clearing the marker', async () => {
    markGoogleSigninStarted();
    stubEngine(() => ({ body: { id: 2, email: 'pat@example.com' } }));
    renderAt('/auth/google/callback#token=jwt-2&organization_id=org-2');
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(sessionStorage.getItem('evenbooks.google-signin')).toBeNull();
  });

  it('signs the current account out before another one signs in', async () => {
    setSession(DEMO_SESSION);
    markGoogleSigninStarted();
    const seen: Array<string | null> = [];
    stubEngine(() => {
      seen.push(getSession()?.token ?? null);
      return { body: { id: 2, email: 'pat@example.com' } };
    });
    renderAt('/auth/google/callback#token=jwt-3&organization_id=org-3');
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(seen).toEqual([null]);
    expect(getSession()).toMatchObject({ token: 'jwt-3', email: 'pat@example.com' });
  });

  const INVITE = '/auth/invite/inv-1/accept';

  it('goes back to the invitation the sign-in started from', async () => {
    markGoogleSigninStarted(Date.now(), INVITE);
    stubEngine(() => ({ body: { id: 7, email: 'robin.ash@example.test' } }));
    const router = renderAt('/auth/google/callback#token=jwt&user_id=7&tenant_id=3&organization_id=org-1');
    await waitFor(() => expect(router.state.location.pathname).toBe(INVITE));
  });

  it('keeps the invitation for the second step', async () => {
    markGoogleSigninStarted(Date.now(), INVITE);
    const router = renderAt('/auth/google/callback#challenge_token=ch&purpose=verify');
    expect(await screen.findByText('Code page')).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ redirect: INVITE });
  });

  it('never returns to any other page', async () => {
    markGoogleSigninStarted(Date.now(), '/invoices');
    stubEngine(() => ({ body: { id: 7, email: 'robin.ash@example.test' } }));
    renderAt('/auth/google/callback#token=jwt&user_id=7&tenant_id=3&organization_id=org-1');
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
  });
});
