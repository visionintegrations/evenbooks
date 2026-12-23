import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const assertPasskey = vi.fn<(optionsJson: string) => Promise<string>>();
vi.mock('@/lib/auth/webauthn', async (orig) => ({
  ...(await orig<object>()),
  assertPasskey: (o: string) => assertPasskey(o),
}));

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
  const view = render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { ...view, router };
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
  beforeEach(() => setSession(null)); // a signed-out page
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

  it('passkey-only without browser support: opens on the recovery code, no classic-app hint', async () => {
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
    expect(screen.queryByText(/classic app/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use a passkey' })).not.toBeInTheDocument();
  });

  describe('with a passkey (G36)', () => {
    beforeEach(() => {
      vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: { get: vi.fn(), create: vi.fn() },
      });
      saveChallenge({
        purpose: 'verify',
        token: 'ch-1',
        expiresAt: Date.now() + 60_000,
        methods: ['webauthn', 'totp', 'recovery_code'],
        email: 'a@example.com',
      });
    });
    afterEach(() => {
      delete (navigator as { credentials?: unknown }).credentials;
      assertPasskey.mockReset();
    });

    it('passkey + recovery codes only: points to the recovery codes, not "a code"', async () => {
      saveChallenge({
        purpose: 'verify',
        token: 'ch-1',
        expiresAt: Date.now() + 60_000,
        methods: ['webauthn', 'recovery_code'],
        email: 'a@example.com',
      });
      renderAt('/login/verify');
      expect(await screen.findByRole('button', { name: 'Use a passkey' })).toBeInTheDocument();
      expect(screen.getByText(/Enter one of your recovery codes\./)).toBeInTheDocument();
      expect(screen.queryByText(/Use a code instead/)).not.toBeInTheDocument();
      expect(screen.getByLabelText('Recovery code')).toBeInTheDocument();
    });

    it('offers the passkey first and signs in with prepare + verify', async () => {
      assertPasskey.mockResolvedValue('{"id":"cred"}');
      const bodies: unknown[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (req: Request) => {
          const path = new URL(req.url).pathname;
          bodies.push([path, await req.json()]);
          if (path === '/api/auth/signin/mfa/prepare')
            return json({ method: 'webauthn', ready: true, options_json: '{"challenge":"AQID"}' });
          return json(session);
        }),
      );
      const user = userEvent.setup();
      renderAt('/login/verify?redirect=%2Fdashboard');
      // The app code stays as a fallback.
      expect(await screen.findByLabelText('6-digit code')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Use a passkey' }));
      expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
      expect(getSession()).toMatchObject({ token: 'tok', email: 'a@example.com' });
      expect(loadChallenge()).toBeNull();
      expect(assertPasskey).toHaveBeenCalledWith('{"challenge":"AQID"}');
      expect(bodies).toEqual([
        ['/api/auth/signin/mfa/prepare', { challenge_token: 'ch-1', method: 'webauthn' }],
        [
          '/api/auth/signin/mfa/verify',
          { challenge_token: 'ch-1', method: 'webauthn', credential_json: '{"id":"cred"}' },
        ],
      ]);
    });

    it('closing the prompt keeps the page usable with no message', async () => {
      assertPasskey.mockRejectedValue(new DOMException('closed', 'NotAllowedError'));
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => json({ method: 'webauthn', ready: true, options_json: '{}' })),
      );
      const user = userEvent.setup();
      renderAt('/login/verify');
      const button = await screen.findByRole('button', { name: 'Use a passkey' });
      await user.click(button);
      await waitFor(() => expect(button).toBeEnabled());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(getSession()).toBeNull();
      expect(loadChallenge()?.token).toBe('ch-1');
    });

    it('a refused passkey shows our message and the code still works', async () => {
      assertPasskey.mockResolvedValue('{}');
      vi.stubGlobal(
        'fetch',
        vi.fn(async (req: Request) => {
          const path = new URL(req.url).pathname;
          if (path === '/api/auth/signin/mfa/prepare')
            return json({ method: 'webauthn', options_json: '{}' });
          return json({ errors: [{ type: 'WEBAUTHN_VERIFICATION_FAILED' }] }, 401);
        }),
      );
      const user = userEvent.setup();
      renderAt('/login/verify');
      await user.click(await screen.findByRole('button', { name: 'Use a passkey' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('That passkey didn’t work here.');
      expect(screen.getByLabelText('6-digit code')).toBeEnabled();
    });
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

  describe('keeps an invitation on the way back to sign in', () => {
    const invite = '/auth/invite/inv-1/accept';
    const url = (page: string) => `${page}?redirect=${encodeURIComponent(invite)}`;
    const setup = () =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => json({ secret: 'ABCD', otpauth_url: 'otpauth://totp/x?secret=ABCD' })),
      );

    it.each(['/login/verify', '/login/setup'])('when the challenge of %s has expired', async (page) => {
      const { router } = renderAt(url(page));
      expect(await screen.findByText('Sign-in page')).toBeInTheDocument();
      expect(router.state.location.search).toEqual({ redirect: invite });
    });

    it('on Cancel in two-step setup', async () => {
      pending('setup');
      setup();
      const user = userEvent.setup();
      const { router } = renderAt(url('/login/setup'));
      await user.click(await screen.findByRole('button', { name: 'Cancel' }));
      expect(await screen.findByText('Sign-in page')).toBeInTheDocument();
      expect(router.state.location.search).toEqual({ redirect: invite });
    });

    it('on "Back to sign in" when setup cannot start', async () => {
      pending('setup');
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => json({ errors: [{ type: 'NOPE', message: 'x' }] }, 500)),
      );
      const user = userEvent.setup();
      const { router } = renderAt(url('/login/setup'));
      await user.click(await screen.findByRole('link', { name: 'Back to sign in' }));
      expect(await screen.findByText('Sign-in page')).toBeInTheDocument();
      expect(router.state.location.search).toEqual({ redirect: invite });
    });
  });
});
