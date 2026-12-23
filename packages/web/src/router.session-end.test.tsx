import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { ToastProvider } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { DEMO_SESSION, getSession, setSession, subscribeSession, type Session } from '@/lib/auth/session';
import { NOTICES } from '@/lib/auth/two-step';
import { ShortcutProvider } from '@/lib/shortcuts/provider';
import { otherTabStores } from '@/test/other-tab';
import { stubEngine } from '@/test/stub-engine';
import { router as appRouter } from './router';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const LIVE: Session = { mode: 'api', token: 'tok', organizationId: 'org1', email: 'robin.ash@example.test' };
const FIXTURES = /alex\.morgan@example\.com|Sample data/;

/** What the engine answers on tenant routes; the account gate always passes. */
let tenant: { status: number; body: unknown } | 'unreachable';
const EXPIRED = { status: 401, body: { statusCode: 401, message: 'Unauthorized' } };

let verified = true;
let companyReady = true;
let seen: string[];
let stop: () => void;

/** The app's own routes and guards, on a fresh router per test. */
let router: typeof appRouter;

function open(path: string) {
  router = createRouter({
    routeTree: appRouter.routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  }) as typeof appRouter;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const unsubscribe = subscribeSession(() => client.clear()); // as main.tsx does
  const observer = new MutationObserver(() => seen.push(document.body.textContent ?? ''));
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  stop = () => {
    unsubscribe();
    observer.disconnect();
  };
  render(
    <QueryClientProvider client={client}>
      <ShortcutProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </ShortcutProvider>
    </QueryClientProvider>,
  );
}

// Lazy screens are imported on first use, which is slow under a parallel run.
const SLOW = { timeout: 15_000 };

describe('when the session ends while a screen is open', { timeout: 40_000 }, () => {
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('min-width'),
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      })),
    );
    sessionStorage.clear();
    seen = [];
    tenant = EXPIRED;
    verified = true;
    companyReady = true;
    stubEngine((req) => {
      const { pathname } = new URL(req.url);
      if (pathname === '/api/auth/account') return { body: { email: LIVE.email, verified } };
      if (pathname === '/api/auth/signin') return { body: { access_token: 'tok3', organization_id: 'org1' } };
      if (pathname === '/api/organization/current') return { body: { is_ready: companyReady, metadata: {} } };
      if (pathname.startsWith('/api/auth/')) return { body: {} };
      if (tenant === 'unreachable') throw new TypeError('Failed to fetch');
      return tenant;
    });
  });
  afterEach(() => {
    stop();
    setSession(null);
    vi.unstubAllGlobals();
  });

  it.each(['/chart-of-accounts?from=menu', '/invoices/new'])(
    'expired token on %s: sign-in page with the way back, no fixtures on the way',
    async (path) => {
      setSession(LIVE);
      open(path);
      expect(await screen.findByRole('heading', { name: 'Sign in' }, SLOW)).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(NOTICES.sessionExpired);
      expect(getSession()).toBeNull();
      expect(router.state.location.pathname).toBe('/login');
      expect((router.state.location.search as { redirect?: string }).redirect).toContain(path.split('?')[0]);
      expect(seen.filter((text) => FIXTURES.test(text))).toEqual([]);
    },
  );

  it.each(['/dashboard', '/setup', '/customers'])(
    'opens company setup from %s, still signed in, when there is no company yet',
    async (path) => {
      companyReady = false;
      setSession(LIVE);
      open(path);
      expect(await screen.findByRole('heading', { name: 'Set up your company' }, SLOW)).toBeInTheDocument();
      await act(() => new Promise((done) => setTimeout(done, 200)));
      expect(router.state.location.pathname).toBe('/setup');
      expect(getSession()).not.toBeNull();
    },
  );

  it('keeps the reason of a revoked session', async () => {
    tenant = { status: 401, body: { code: 'SESSION_REVOKED' } };
    setSession(LIVE);
    open('/chart-of-accounts');
    expect(await screen.findByText(NOTICES.revoked, {}, SLOW)).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ redirect: '/chart-of-accounts' });
  });

  it.each([429, 500, 503, 'unreachable' as const])(
    'a failed load (%s) shows the error, never fixtures',
    async (status) => {
      tenant = status === 'unreachable' ? status : { status, body: { message: 'Not now' } };
      setSession(LIVE);
      open('/chart-of-accounts');
      expect(
        (await screen.findAllByRole('button', { name: /try again|retry/i }, SLOW)).length,
      ).toBeGreaterThan(0);
      expect(getSession()).toEqual(LIVE);
      expect(router.state.location.pathname).toBe('/chart-of-accounts');
      expect(seen.filter((text) => FIXTURES.test(text))).toEqual([]);
    },
  );

  it('a deliberate sign-out goes to a plain sign-in page', async () => {
    tenant = { status: 500, body: {} };
    setSession(LIVE);
    open('/chart-of-accounts');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Your profile' }, SLOW));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }, SLOW));
    expect(await screen.findByRole('heading', { name: 'Sign in' }, SLOW)).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(router.state.location.search).toEqual({});
    expect(seen.filter((text) => FIXTURES.test(text))).toEqual([]);
  });

  it.each(['/chart-of-accounts', '/invoices/new'])(
    'a sign-out in another tab takes %s down and opens a plain sign-in page',
    async (path) => {
      tenant = { status: 500, body: {} };
      setSession(LIVE);
      open(path);
      await screen.findByRole('button', { name: /Your profile|Close/ }, SLOW);
      act(() => otherTabStores(null));
      expect(await screen.findByRole('heading', { name: 'Sign in' }, SLOW)).toBeInTheDocument();
      expect(router.state.location.search).toEqual({});
    },
  );

  it.each(['org1', 'org2'])(
    'another user signing in in another tab (%s) opens Home',
    async (organizationId) => {
      tenant = { status: 500, body: {} };
      setSession(LIVE);
      open('/chart-of-accounts');
      await screen.findByRole('button', { name: 'Your profile' }, SLOW);
      const other: Session = { mode: 'api', token: 'tok2', organizationId, email: 'sam@example.test' };
      act(() => otherTabStores(other));
      await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'), SLOW);
      expect(getSession()).toEqual(other);
    },
  );

  it('a new token from another tab leaves the screen as it is', async () => {
    tenant = { status: 500, body: {} };
    setSession(LIVE);
    open('/chart-of-accounts');
    const profile = await screen.findByRole('button', { name: 'Your profile' }, SLOW);
    act(() => otherTabStores({ ...LIVE, token: 'fresh', organizationId: 'org2' }));
    expect(profile).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/chart-of-accounts');
    expect(getSession()).toEqual({ ...LIVE, token: 'fresh' });
  });

  it('an onboarding page also closes when the session ends', async () => {
    verified = false;
    setSession(LIVE);
    open('/verify-email');
    await screen.findByRole('heading', { name: 'Check your inbox' }, SLOW);
    act(() => otherTabStores(null));
    expect(await screen.findByRole('heading', { name: 'Sign in' }, SLOW)).toBeInTheDocument();
  });

  it.each([
    [LIVE.email, '/chart-of-accounts'],
    ['sam@example.test', '/dashboard'],
  ])('after an expiry, %s signing in lands on %s', async (email, landing) => {
    setSession(LIVE);
    open('/chart-of-accounts');
    await screen.findByRole('heading', { name: 'Sign in' }, SLOW);
    tenant = { status: 500, body: {} };
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Email'), email);
    await user.type(screen.getByLabelText('Password'), 'secret-pass');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(landing), SLOW);
    expect(getSession()?.email).toBe(email);
  });

  it('sample data is refused while another tab is signed in', async () => {
    setSession(null);
    open('/login');
    const demo = await screen.findByRole('button', { name: 'Explore with sample data' }, SLOW);
    act(() => otherTabStores(LIVE));
    await userEvent.setup().click(demo);
    expect(await screen.findByRole('alert')).toHaveTextContent(/signed in in another tab/);
    expect(router.state.location.pathname).toBe('/login');
    expect(JSON.parse(localStorage.getItem('evenbooks.session')!)).toEqual(LIVE);
  });

  it('leaves public pages alone', async () => {
    setSession(LIVE);
    open('/forgot-password');
    const heading = await screen.findByRole('heading', { level: 1 }, SLOW);
    await act(async () => {
      await (api.GET as unknown as (url: string) => Promise<unknown>)('/api/accounts');
    });
    expect(getSession()).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(heading.textContent!),
    );
    expect(router.state.location.pathname).toBe('/forgot-password');
  });

  it('sample data still shows the fixtures', async () => {
    setSession(DEMO_SESSION);
    open('/chart-of-accounts');
    expect(await screen.findByRole('table', { name: 'Chart of accounts' }, SLOW)).toBeInTheDocument();
    expect(screen.getAllByText('Sample data').length).toBeGreaterThan(0);
  });
});
