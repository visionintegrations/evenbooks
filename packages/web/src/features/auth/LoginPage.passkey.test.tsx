import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/api/errors';
import { getSession, setSession } from '@/lib/auth/session';
import { mockOnboarding as M } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { LoginPage, passkeySigninMessage } from './LoginPage';

const assertPasskey = vi.fn<(optionsJson: string) => Promise<string>>();
vi.mock('@/lib/auth/webauthn', async (orig) => ({
  ...(await orig<object>()),
  assertPasskey: (o: string) => assertPasskey(o),
}));

const renderPage = () =>
  renderRoute(() => <LoginPage />, { routePath: '/login', url: '/login?redirect=%2Finvoices' });

const supportPasskeys = () => {
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: { get: vi.fn(), create: vi.fn() },
  });
};

describe('<LoginPage /> passkeys (G36)', () => {
  beforeEach(() => {
    setSession(null); // a signed-out page
    sessionStorage.clear(); // in a tab where nobody was signed in before
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as { credentials?: unknown }).credentials;
    assertPasskey.mockReset();
    setSession(null);
  });

  it('hides the passkey button when the browser has no WebAuthn', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    stubEngine(() => ({ body: M.meta }));
    renderPage();
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByRole('button', { name: /passkey/i })).not.toBeInTheDocument();
  });

  it('signs in with a passkey, no email typed, and goes to the redirect target', async () => {
    supportPasskeys();
    assertPasskey.mockResolvedValue('{"id":"cred"}');
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/auth/meta') return { body: M.meta };
      if (path === '/api/auth/signin/passkey/options')
        return { body: { challenge_token: 'c1', options_json: '{}' } };
      if (path === '/api/auth/signin/passkey/verify')
        return { body: { access_token: 'tok', organization_id: 'org', tenant_id: 1, user_id: 2 } };
      if (path === '/api/auth/account') return { body: { id: 2, email: 'pk@example.com' } };
      return undefined;
    });
    const user = userEvent.setup();
    const { router } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    await waitFor(() => expect(getSession()?.token).toBe('tok'));
    expect(getSession()?.email).toBe('pk@example.com');
    await waitFor(() => expect(router.state.location.pathname).toBe('/invoices'));
    expect(calls.find((c) => c.path === '/api/auth/signin/passkey/verify')?.body).toEqual({
      challenge_token: 'c1',
      credential_json: '{"id":"cred"}',
    });
  });

  it('a failed account lookup still signs in (the email stays empty, as for Google)', async () => {
    supportPasskeys();
    assertPasskey.mockResolvedValue('{"id":"cred"}');
    stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/auth/meta') return { body: M.meta };
      if (path === '/api/auth/signin/passkey/options')
        return { body: { challenge_token: 'c1', options_json: '{}' } };
      if (path === '/api/auth/signin/passkey/verify')
        return { body: { access_token: 'tok', organization_id: 'org' } };
      if (path === '/api/auth/account') return { status: 500, body: { message: 'down' } };
      return undefined;
    });
    const user = userEvent.setup();
    const { router } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    await waitFor(() => expect(getSession()?.token).toBe('tok'));
    expect(getSession()?.email).toBe('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/invoices'));
  });

  it('puts the passkey button below the "or" divider, after the password form', async () => {
    supportPasskeys();
    stubEngine(() => ({ body: M.meta }));
    renderPage();
    const passkey = await screen.findByRole('button', { name: 'Sign in with a passkey' });
    const submit = screen.getByRole('button', { name: 'Sign in' });
    const divider = screen.getByText('or');
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(submit, divider)).toBe(true);
    expect(follows(divider, passkey)).toBe(true);
  });

  it('closing the passkey prompt shows nothing and the button works again', async () => {
    supportPasskeys();
    assertPasskey.mockRejectedValue(new DOMException('closed', 'NotAllowedError'));
    stubEngine((req) =>
      new URL(req.url).pathname === '/api/auth/signin/passkey/options'
        ? { body: { challenge_token: 'c1', options_json: '{}' } }
        : { body: M.meta },
    );
    const user = userEvent.setup();
    renderPage();
    const button = await screen.findByRole('button', { name: 'Sign in with a passkey' });
    await user.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(getSession()).toBeNull();
  });

  it('an unknown passkey says so in our words', async () => {
    supportPasskeys();
    assertPasskey.mockResolvedValue('{}');
    stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/auth/signin/passkey/options')
        return { body: { challenge_token: 'c1', options_json: '{}' } };
      if (path === '/api/auth/signin/passkey/verify')
        return { status: 401, body: { errors: [{ type: 'WEBAUTHN_VERIFICATION_FAILED' }] } };
      return { body: M.meta };
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That passkey is not registered here. Use your password instead.',
    );
  });

  it('maps the other failures', () => {
    expect(passkeySigninMessage(new DOMException('x', 'AbortError'))).toBeNull();
    expect(passkeySigninMessage(new ApiError('x', 429))).toBe(
      'Too many attempts. Wait a few minutes, then try again.',
    );
    expect(passkeySigninMessage(new ApiError('x', 400, ['WEBAUTHN_CHALLENGE_INVALID']))).toBe(
      'That took too long. Try again.',
    );
    expect(passkeySigninMessage(new ApiError('x', 400, ['TWO_FACTOR_CHALLENGE_INVALID']))).toBe(
      'That took too long. Try again.',
    );
    expect(passkeySigninMessage(new ApiError('x', 403, ['USER_INACTIVE']))).toBe(
      'This account is turned off. Ask your company admin.',
    );
    expect(passkeySigninMessage(new DOMException('x', 'SecurityError'))).toMatch(/could not use a passkey/);
  });
});
