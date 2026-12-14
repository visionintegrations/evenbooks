import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { mockOnboarding as M } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { LoginPage } from './LoginPage';

const renderPage = () => renderRoute(() => <LoginPage />, { routePath: '/login', url: '/login' });

describe('<LoginPage /> links (M8 P1b)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('links to the password reset request page and, when sign-up is open, to /signup', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/auth/meta' ? { body: M.meta } : undefined,
    );
    renderPage();
    expect(await screen.findByRole('link', { name: 'Forgot password?' })).toHaveAttribute(
      'href',
      '/forgot-password',
    );
    expect(await screen.findByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/signup');
    expect(calls.some((c) => c.path === '/api/auth/meta')).toBe(true);
  });

  it('hides the sign-up link when the engine has sign-up turned off', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/auth/meta' ? { body: M.metaSignupDisabled } : undefined,
    );
    const { client } = renderPage();
    // Wait until the auth/meta query has resolved, so the absence below is the settled state.
    await waitFor(() => expect(client.getQueryState(['auth-meta'])?.status).toBe('success'));
    expect(calls.some((c) => c.path === '/api/auth/meta')).toBe(true);
    expect(screen.queryByRole('link', { name: 'Create an account' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Forgot password?' })).toBeInTheDocument();
  });

  it('hides the sign-up link when the sign-up setting cannot be read', async () => {
    stubEngine(() => ({ status: 500, body: { message: 'down' } }));
    const { client } = renderPage();
    await screen.findByRole('link', { name: 'Forgot password?' });
    await waitFor(() => expect(client.getQueryState(['auth-meta'])?.status).toBe('error'));
    expect(screen.queryByRole('link', { name: 'Create an account' })).not.toBeInTheDocument();
  });
});
