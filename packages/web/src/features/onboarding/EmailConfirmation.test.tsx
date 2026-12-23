import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockOnboarding as M } from '@/mocks/api';
import { getSession, setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { ConfirmEmailPage, readConfirmationLink } from './ConfirmEmailPage';
import { VerifyEmailPage } from './VerifyEmailPage';

// These pages chain several requests (and a router navigation); give slow CI machines room.
configure({ asyncUtilTimeout: 5000 });

const API = {
  mode: 'api' as const,
  token: 'tok',
  organizationId: 'org-new',
  email: 'robin.ash@example.test',
};

beforeEach(() => setSession(null)); // a signed-out page
afterEach(() => {
  vi.unstubAllGlobals();
  setSession(null);
});

describe('readConfirmationLink', () => {
  it('keeps a + in an unencoded email', () => {
    expect(readConfirmationLink('?token=abc&email=a+b@example.test')).toEqual({
      token: 'abc',
      email: 'a+b@example.test',
    });
  });
  it('decodes an encoded email too', () => {
    expect(readConfirmationLink('token=abc&email=a%2Bb%40example.test').email).toBe('a+b@example.test');
  });
  it('returns blanks for a broken link', () => {
    expect(readConfirmationLink('')).toEqual({ token: '', email: '' });
  });
});

describe('<ConfirmEmailPage />', () => {
  const renderPage = (url: string) =>
    renderRoute(() => <ConfirmEmailPage />, { routePath: '/auth/email_confirmation', url });

  it('posts on load with the raw email and offers Continue', async () => {
    const calls = stubEngine(() => ({ body: M.accountVerified }));
    const { router } = renderPage('/auth/email_confirmation?token=t1&email=a+b@example.test');
    expect(await screen.findByRole('heading', { name: 'Email confirmed' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('a+b@example.test is confirmed.');
    // The used token and the email are taken out of the address bar.
    await waitFor(() => expect(router.state.location.searchStr).toBe(''));
    expect(router.state.location.pathname).toBe('/auth/email_confirmation');
    expect(router.history.location.search).toBe('');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/auth/signup/verify',
      body: { email: 'a+b@example.test', token: 't1' },
    });
    expect(screen.getByRole('link', { name: 'Continue' })).toHaveAttribute('href', '/dashboard');
  });

  it('shows our message for an invalid token', async () => {
    stubEngine(() => ({ status: 400, body: M.error('SIGNUP_CONFIRM_TOKEN_INVALID') }));
    const { router } = renderPage('/auth/email_confirmation?token=bad&email=a@example.test');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This confirmation link isn’t valid or was already used.',
    );
    await waitFor(() => expect(router.state.location.searchStr).toBe(''));
    expect(screen.getByRole('link', { name: 'Sign in to send a new link' })).toBeInTheDocument();
  });

  it('says when the link is incomplete', async () => {
    const calls = stubEngine(() => ({ body: {} }));
    renderPage('/auth/email_confirmation?token=t1');
    expect(await screen.findByRole('alert')).toHaveTextContent('This confirmation link is incomplete.');
    expect(calls).toHaveLength(0);
  });
});

describe('<VerifyEmailPage />', () => {
  const renderPage = () => renderRoute(() => <VerifyEmailPage />, { routePath: '/verify-email' });

  it('shows the address and resends the link', async () => {
    const user = userEvent.setup();
    setSession(API);
    const calls = stubEngine((req) =>
      req.method === 'GET' ? { body: M.accountUnverified } : { body: { code: 200, message: 'sent' } },
    );
    renderPage();
    expect(await screen.findByText('robin.ash@example.test')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resend email' }));
    expect(
      await screen.findByText('We sent a new link. It can take a minute to arrive.'),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/auth/signup/verify/resend')).toBe(true);
  });

  it('continues when the email is already confirmed', async () => {
    const user = userEvent.setup();
    setSession(API);
    stubEngine((req) =>
      req.method === 'GET'
        ? { body: M.accountUnverified }
        : { status: 400, body: M.error('USER_ALREADY_VERIFIED') },
    );
    const { router } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Resend email' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
  });

  it('signs out', async () => {
    const user = userEvent.setup();
    setSession(API);
    stubEngine(() => ({ body: M.accountUnverified }));
    const { router } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(getSession()).toBeNull();
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});
