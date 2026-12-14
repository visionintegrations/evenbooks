import { afterEach, describe, expect, it, vi } from 'vitest';
import { configure, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockOnboarding as M } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { ForgotPasswordPage } from './ForgotPasswordPage';
import { ResetPasswordPage } from './ResetPasswordPage';

// These pages chain several requests (and a router navigation); give slow CI machines room.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => vi.unstubAllGlobals());

describe('<ForgotPasswordPage />', () => {
  it('always ends on the same message', async () => {
    const user = userEvent.setup();
    const calls = stubEngine(() => ({ body: {} }));
    renderRoute(() => <ForgotPasswordPage />, { routePath: '/forgot-password' });
    await user.type(await screen.findByLabelText('Email'), 'nobody@example.test');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(
      await screen.findByText(
        'If an account uses that email, we sent a link to reset the password. It works for 1 hour.',
      ),
    ).toBeInTheDocument();
    expect(calls[0]).toMatchObject({
      path: '/api/auth/send_reset_password',
      body: { email: 'nobody@example.test' },
    });
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login');
  });

  it('needs an email', async () => {
    const user = userEvent.setup();
    const calls = stubEngine(() => ({ body: {} }));
    renderRoute(() => <ForgotPasswordPage />, { routePath: '/forgot-password' });
    await user.click(await screen.findByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByText('Enter your email')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('shows the 429 text', async () => {
    const user = userEvent.setup();
    stubEngine(() => ({ status: 429, body: { message: 'ThrottlerException' } }));
    renderRoute(() => <ForgotPasswordPage />, { routePath: '/forgot-password' });
    await user.type(await screen.findByLabelText('Email'), 'a@example.test');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Wait a minute and try again.',
    );
  });
});

describe('<ResetPasswordPage />', () => {
  const renderPage = () =>
    renderRoute(() => <ResetPasswordPage />, {
      routePath: '/auth/reset_password/$token',
      url: '/auth/reset_password/rt-1',
    });

  async function submit(user: ReturnType<typeof userEvent.setup>, a: string, b = a) {
    await user.type(await screen.findByLabelText('New password'), a);
    await user.type(screen.getByLabelText('Confirm password'), b);
    await user.click(screen.getByRole('button', { name: 'Save password' }));
  }

  it('saves the new password and offers sign-in', async () => {
    const user = userEvent.setup();
    const calls = stubEngine(() => ({ body: {} }));
    renderPage();
    await submit(user, 'brand-new-password');
    expect(await screen.findByRole('heading', { name: 'Password saved' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/auth/reset_password/rt-1',
      body: { password: 'brand-new-password' },
    });
  });

  it('checks that the passwords match', async () => {
    const user = userEvent.setup();
    const calls = stubEngine(() => ({ body: {} }));
    renderPage();
    await submit(user, 'brand-new-password', 'brand-new-passwore');
    expect(await screen.findByText('The passwords don’t match')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  async function expectDeadLink() {
    expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeInTheDocument();
    expect(
      screen.getByText('Reset links work once and for 1 hour. This one has expired or was already used.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Send a new link' })).toHaveAttribute('href', '/forgot-password');
    // The form is gone, so the dead token can't be submitted again.
    expect(screen.queryByRole('button', { name: 'Save password' })).not.toBeInTheDocument();
  }

  it('an expired link (TOKEN_EXPIRED) shows that the link no longer works', async () => {
    const user = userEvent.setup();
    const calls = stubEngine(() => ({ status: 400, body: M.error('TOKEN_EXPIRED') }));
    renderPage();
    await submit(user, 'brand-new-password');
    await expectDeadLink();
    expect(calls).toHaveLength(1);
  });

  it('an already used link (TOKEN_INVALID) shows that the link no longer works', async () => {
    const user = userEvent.setup();
    const calls = stubEngine(() => ({ status: 400, body: M.error('TOKEN_INVALID') }));
    renderPage();
    await submit(user, 'brand-new-password');
    await expectDeadLink();
    expect(calls).toHaveLength(1);
  });

  it.each(['USER_NOT_FOUND'])('%s shows the request-again page', async (code) => {
    const user = userEvent.setup();
    stubEngine(() => ({ status: 400, body: M.error(code) }));
    renderPage();
    await submit(user, 'brand-new-password');
    expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Send a new link' })).toHaveAttribute('href', '/forgot-password');
  });
});
