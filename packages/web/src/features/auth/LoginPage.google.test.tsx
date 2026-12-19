import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { LoginPage } from './LoginPage';

const renderPage = (url = '/login') => renderRoute(() => <LoginPage />, { routePath: '/login', url });
const meta = (google: boolean) => (req: Request) =>
  new URL(req.url).pathname === '/api/auth/meta'
    ? { body: { signup_disabled: false, google_enabled: google } }
    : undefined;

describe('<LoginPage /> Google sign-in (G37)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows "Sign in with Google" as a full-page link to the engine when Google is on', async () => {
    stubEngine(meta(true));
    renderPage();
    expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toHaveAttribute(
      'href',
      '/api/auth/google',
    );
  });

  it('hides the button when Google is off', async () => {
    stubEngine(meta(false));
    const { client } = renderPage();
    await waitFor(() => expect(client.getQueryState(['auth-meta'])?.status).toBe('success'));
    expect(screen.queryByRole('link', { name: 'Sign in with Google' })).not.toBeInTheDocument();
  });

  it('hides the button while the setting loads and when it cannot be read', async () => {
    let answer: (v: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((r) => (answer = r))),
    );
    renderPage();
    await screen.findByRole('link', { name: 'Forgot password?' });
    expect(screen.queryByRole('link', { name: 'Sign in with Google' })).not.toBeInTheDocument();
    answer(new Response('{}', { status: 500 }));

    vi.unstubAllGlobals();
    stubEngine(() => ({ status: 500, body: { message: 'down' } }));
    const { client } = renderPage();
    await waitFor(() => expect(client.getQueryState(['auth-meta'])?.status).toBe('error'));
    expect(screen.queryByRole('link', { name: 'Sign in with Google' })).not.toBeInTheDocument();
  });

  it.each([
    ['account_inactive', 'This account is turned off. Ask your company admin.'],
    ['no_active_workspace', 'This account is not part of a company yet.'],
    ['access_denied', 'Google sign-in was cancelled.'],
    ['google_auth_failed', 'Google sign-in did not work. Try again or use your password.'],
    ['google_signin_not_started', 'Sign-in could not be completed. Start again.'],
    ['invalid_request', 'Google sign-in did not work. Try again or use your password.'],
    ['%3Cb%3Ehi', 'Google sign-in did not work. Try again or use your password.'],
  ])('explains ?error=%s in fixed wording', async (code, text) => {
    stubEngine(meta(true));
    renderPage(`/login?error=${code}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByRole('alert')).not.toHaveTextContent(decodeURIComponent(code));
  });

  it('shows no Google message without an error code', async () => {
    stubEngine(meta(true));
    renderPage();
    await screen.findByRole('link', { name: 'Sign in with Google' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('<LoginPage /> "Create company" link', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['sign-up is open', { signup_disabled: false }, true],
    ['it is closed but some emails are let in', { signup_disabled: true, signup_has_exceptions: true }, true],
    ['it is closed to everyone', { signup_disabled: true, signup_has_exceptions: false }, false],
  ])('when %s', async (_, body, shown) => {
    stubEngine(() => ({ body }));
    const { client } = renderPage();
    await waitFor(() => expect(client.getQueryState(['auth-meta'])?.status).toBe('success'));
    if (shown) {
      expect(await screen.findByRole('link', { name: 'Create company' })).toHaveAttribute('href', '/signup');
    } else {
      expect(screen.queryByRole('link', { name: 'Create company' })).not.toBeInTheDocument();
    }
  });
});
