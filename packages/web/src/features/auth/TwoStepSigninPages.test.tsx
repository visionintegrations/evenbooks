import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { getSession, setSession } from '@/lib/auth/session';
import { loadChallenge, NOTICES, saveChallenge, takeSigninNotice } from '@/lib/auth/two-step';
import { SetupPage, VerifyPage } from './TwoStepSigninPages';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function renderAt(path: string) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const routes = [
    createRoute({ getParentRoute: () => root, path: '/login', component: () => <p>Sign-in page</p> }),
    createRoute({ getParentRoute: () => root, path: '/login/verify', component: VerifyPage }),
    createRoute({ getParentRoute: () => root, path: '/login/setup', component: SetupPage }),
    createRoute({ getParentRoute: () => root, path: '/dashboard', component: () => <p>Dashboard page</p> }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const pending = (purpose: 'verify' | 'setup' = 'verify') =>
  saveChallenge({
    purpose,
    token: 'ch-1',
    expiresAt: Date.now() + 60_000,
    methods: ['totp', 'recovery_code'],
    email: 'a@example.com',
  });

const session = { access_token: 'tok', organization_id: 'org', tenant_id: 1, user_id: 2 };

describe('sign-in second step (M8b)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
    sessionStorage.clear();
  });

  it('signs in with a 6-digit code, sent with the challenge token, as soon as it is complete', async () => {
    pending();
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => {
        expect(new URL(req.url).pathname).toBe('/api/auth/signin/2fa');
        bodies.push(await req.json());
        return json(session);
      }),
    );
    const user = userEvent.setup();
    renderAt('/login/verify');
    await user.type(await screen.findByLabelText('6-digit code'), '123456');
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(bodies).toEqual([{ challenge_token: 'ch-1', code: '123456' }]);
    expect(getSession()?.token).toBe('tok');
    expect(loadChallenge()).toBeNull();
  });

  it('shows the error and clears the field after a wrong code', async () => {
    pending();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ errors: [{ type: 'TWO_FACTOR_CODE_INVALID', message: 'x' }] }, 400)),
    );
    const user = userEvent.setup();
    renderAt('/login/verify');
    const field = await screen.findByLabelText('6-digit code');
    await user.type(field, '000000');
    expect(await screen.findByRole('alert')).toHaveTextContent('That code didn’t work');
    expect(field).toHaveValue('');
    expect(getSession()).toBeNull();
  });

  it('accepts a recovery code instead', async () => {
    pending();
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => {
        const path = new URL(req.url).pathname;
        if (path === '/api/auth/two-factor') return json({ enabled: true, recovery_codes_remaining: 9 });
        bodies.push(await req.json());
        return json(session);
      }),
    );
    const user = userEvent.setup();
    renderAt('/login/verify');
    await user.click(await screen.findByRole('button', { name: 'Use a recovery code instead' }));
    await user.type(screen.getByLabelText('Recovery code'), ' ABCD-EFGH-JKMN-PQRS ');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(bodies[0]).toEqual({ challenge_token: 'ch-1', recovery_code: 'abcd-efgh-jkmn-pqrs' });
  });

  it('goes back to sign in with a message when the sign-in timed out', async () => {
    pending();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ errors: [{ type: 'TWO_FACTOR_CHALLENGE_INVALID' }] }, 401)),
    );
    const user = userEvent.setup();
    renderAt('/login/verify');
    await user.type(await screen.findByLabelText('6-digit code'), '123456');
    expect(await screen.findByText('Sign-in page')).toBeInTheDocument();
    expect(takeSigninNotice()).toBe(NOTICES.expired);
  });

  it('opens on the recovery code when the authenticator app is not offered (passkey-only)', async () => {
    saveChallenge({
      purpose: 'verify',
      token: 'ch-1',
      expiresAt: Date.now() + 60_000,
      methods: ['webauthn', 'recovery_code'],
      email: 'a@example.com',
    });
    renderAt('/login/verify');
    expect(await screen.findByLabelText('Recovery code')).toBeInTheDocument();
    expect(screen.queryByLabelText('6-digit code')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /code from my app/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('passkey-hint')).toHaveTextContent('classic app');
  });

  it('goes back to sign in when there is no pending sign-in', async () => {
    renderAt('/login/verify');
    expect(await screen.findByText('Sign-in page')).toBeInTheDocument();
  });

  it('required setup: scan, confirm, then signs in only after the recovery codes are saved', async () => {
    pending('setup');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => {
        const path = new URL(req.url).pathname;
        if (path === '/api/auth/signin/2fa/setup') {
          return json({
            secret: 'JBSWY3DPEHPK3PXP',
            otpauth_url: 'otpauth://totp/Evenbooks:a?secret=JBSWY3DPEHPK3PXP',
          });
        }
        expect(path).toBe('/api/auth/signin/2fa/setup/confirm');
        expect(await req.json()).toEqual({ challenge_token: 'ch-1', code: '654321' });
        return json({ ...session, recovery_codes: ['aaaa-bbbb-cccc-dddd'] });
      }),
    );
    const user = userEvent.setup();
    renderAt('/login/setup');
    expect(await screen.findByText('JBSW Y3DP EHPK 3PXP')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Code from your app'), '654321');
    expect(await screen.findByRole('list', { name: 'Recovery codes' })).toHaveTextContent(
      'aaaa-bbbb-cccc-dddd',
    );
    expect(getSession()).toBeNull();
    // The challenge is spent: gone from sessionStorage while the codes are on screen, and leaving warns.
    expect(loadChallenge()).toBeNull();
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: /I saved my recovery codes/ }));
    await user.click(screen.getByRole('button', { name: 'Continue to Evenbooks' }));
    await waitFor(() => expect(getSession()?.token).toBe('tok'));
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    const after = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });
});
