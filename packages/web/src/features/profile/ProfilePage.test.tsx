import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { getSession, setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { ProfilePage } from './ProfilePage';

const path = (req: Request) => new URL(req.url).pathname;

function engine(password: (body: unknown) => { status?: number; body: unknown }) {
  let first = 'Robin';
  return stubEngine((req, body) => {
    const p = path(req);
    if (p === '/api/auth/account')
      return { body: { id: 40, first_name: first, last_name: 'Ash', email: 'robin.ash@example.test' } };
    if (p === '/api/users')
      return {
        body: [
          {
            id: 4,
            first_name: first,
            last_name: 'Ash',
            email: 'robin.ash@example.test',
            system_user_id: 40,
            role_id: 2,
            is_invite_accepted: true,
            active: true,
          },
        ],
      };
    if (p === '/api/users/4' && req.method === 'PUT') {
      first = (body as { firstName: string }).firstName;
      return { body: { id: 4 } };
    }
    if (p === '/api/ob/auth/password') return password(body);
    return undefined;
  });
}

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('My profile', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'old-tok', organizationId: 'org1', email: 'robin.ash@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('saves your name through your own user row, keeping role and email', async () => {
    const calls = engine(() => ({ body: {} }));
    renderRoute(ProfilePage, { routePath: '/account/profile' });
    expect(await screen.findByTestId('profile-email')).toHaveTextContent('robin.ash@example.test');
    expect(screen.getByRole('link', { name: /Sign-in & security/ })).toHaveAttribute(
      'href',
      '/account/security',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fill('First name', 'Robyn');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('profile-name')).toHaveTextContent('Robyn Ash'));
    expect(calls.find((c) => c.method === 'PUT')).toMatchObject({
      path: '/api/users/4',
      body: { firstName: 'Robyn', lastName: 'Ash', email: 'robin.ash@example.test', roleId: 2 },
    });
  });

  it('changes the password, swaps the token and stays on the page', async () => {
    engine(() => ({ body: { changed: true, token: 'new-tok' } }));
    renderRoute(ProfilePage, { routePath: '/account/profile' });
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }));
    fill('Current password', 'old-password-1');
    fill('New password', 'new-password-2');
    fill('Confirm new password', 'new-password-2');
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    expect(getSession()?.token).toBe('new-tok');
  });

  it('shows a wrong current password on its field', async () => {
    engine(() => ({ status: 400, body: { errors: [{ type: 'CURRENT_PASSWORD_INVALID' }] } }));
    renderRoute(ProfilePage, { routePath: '/account/profile' });
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }));
    fill('Current password', 'wrong-password');
    fill('New password', 'new-password-2');
    fill('Confirm new password', 'new-password-2');
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(await screen.findByText('Your current password isn’t right.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Set a password by email' })).toBeInTheDocument();
    expect(getSession()?.token).toBe('old-tok');
  });

  it('checks the form before sending', async () => {
    const calls = engine(() => ({ body: {} }));
    renderRoute(ProfilePage, { routePath: '/account/profile' });
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }));
    fill('Current password', 'old-password-1');
    fill('New password', 'short');
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(await screen.findByText('Use at least 10 characters.')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/ob/auth/password')).toBe(false);
  });

  it.each([
    ['two-step is on', { changed: true, sign_in_required: true }],
    ['no new token comes back', { changed: true }],
  ])('clears the session and goes to sign-in when %s', async (_when, body) => {
    engine(() => ({ body }));
    const { router } = renderRoute(ProfilePage, { routePath: '/account/profile' });
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }));
    fill('Current password', 'old-password-1');
    fill('New password', 'new-password-2');
    fill('Confirm new password', 'new-password-2');
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(getSession()).toBeNull();
    expect(localStorage.getItem('evenbooks.session')).toBeNull();
    expect(sessionStorage.getItem('evenbooks.password-changed')).toBeNull();
    expect(sessionStorage.getItem('evenbooks.signin-notice')).toBe('Password changed. Sign in again.');
  });

  it('forgets the "Password changed" note when the session ends', async () => {
    engine(() => ({ body: { changed: true, token: 'new-tok' } }));
    const first = renderRoute(ProfilePage, { routePath: '/account/profile' });
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }));
    fill('Current password', 'old-password-1');
    fill('New password', 'new-password-2');
    fill('Confirm new password', 'new-password-2');
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    first.unmount();

    // Sign out and back in (same browser tab): the note belongs to the old session.
    setSession(null);
    setSession({ mode: 'api', token: 'next-tok', organizationId: 'org1', email: 'robin.ash@example.test' });
    renderRoute(ProfilePage, { routePath: '/account/profile' });
    expect(await screen.findByRole('button', { name: 'Change password' })).toBeInTheDocument();
    expect(screen.queryByText('Password changed')).not.toBeInTheDocument();
  });

  it('clears the "Password changed" note after a minute on the page', async () => {
    const mark = (ago: number) =>
      sessionStorage.setItem(
        'evenbooks.password-changed',
        JSON.stringify({ at: Date.now() - ago, email: 'robin.ash@example.test' }),
      );
    engine(() => ({ body: {} }));
    mark(59_500);
    renderRoute(ProfilePage, { routePath: '/account/profile' });
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Password changed')).not.toBeInTheDocument(), {
      timeout: 3000,
    });
    expect(sessionStorage.getItem('evenbooks.password-changed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Change password' })).toBeInTheDocument();
  });
  it('keeps the "Password changed" note for the full minute, then removes it (fake timers)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      sessionStorage.setItem(
        'evenbooks.password-changed',
        JSON.stringify({ at: Date.now(), email: 'robin.ash@example.test' }),
      );
      engine(() => ({ body: {} }));
      renderRoute(ProfilePage, { routePath: '/account/profile' });
      expect(await screen.findByText('Password changed')).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(55_000);
      });
      expect(screen.getByText('Password changed')).toBeInTheDocument();
      expect(sessionStorage.getItem('evenbooks.password-changed')).not.toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(screen.queryByText('Password changed')).not.toBeInTheDocument();
      expect(sessionStorage.getItem('evenbooks.password-changed')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
