import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockOnboarding as M } from '@/mocks/api';
import { getSession, setSession } from '@/lib/auth/session';
import { clearChallenge, loadChallenge } from '@/lib/auth/two-step';
import { renderRoute } from '@/test/render-route';
import { stubEngine, type Route } from '@/test/stub-engine';
import { SignupPage } from './SignupPage';
import { readPendingCompanyName } from './pending-company';

// These pages chain several requests (and a router navigation); give slow CI machines room.
configure({ asyncUtilTimeout: 5000 });

const path = (req: Request) => new URL(req.url).pathname;
const renderPage = () => renderRoute(() => <SignupPage />, { routePath: '/signup' });

async function fill(user: ReturnType<typeof userEvent.setup>, password = 'long-enough-pw') {
  await user.type(await screen.findByLabelText('First name'), 'Robin');
  await user.type(screen.getByLabelText('Last name'), 'Ash');
  await user.type(screen.getByLabelText('Email'), 'robin.ash@example.test');
  await user.type(screen.getByLabelText('Password'), password);
}

describe('<SignupPage />', () => {
  beforeEach(() => setSession(null)); // a signed-out page
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('creates the account, signs in and goes on to the app', async () => {
    const user = userEvent.setup();
    const calls = stubEngine(((req) => {
      if (path(req) === '/api/auth/meta') return { body: M.meta };
      if (path(req) === '/api/auth/signup') return { status: 201, body: M.signupCreated };
      if (path(req) === '/api/auth/signin') return { body: M.signin };
      return undefined;
    }) as Route);
    const { router } = renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    expect(getSession()).toMatchObject({ mode: 'api', token: 'tok-new', organizationId: 'org-new' });
    expect(calls.find((c) => c.path === '/api/auth/signup')?.body).toEqual({
      firstName: 'Robin',
      lastName: 'Ash',
      email: 'robin.ash@example.test',
      password: 'long-enough-pw',
    });
  });

  it('says it creates a company and its first admin, joins are by invitation, and carries the business name on', async () => {
    const user = userEvent.setup();
    sessionStorage.clear();
    const calls = stubEngine(((req) => {
      if (path(req) === '/api/auth/meta') return { body: M.meta };
      if (path(req) === '/api/auth/signup') return { status: 201, body: M.signupCreated };
      if (path(req) === '/api/auth/signin') return { body: M.signin };
      return undefined;
    }) as Route);
    renderPage();
    await screen.findByLabelText('Business name');
    expect(screen.getByRole('heading', { name: 'Create your company' })).toBeInTheDocument();
    expect(screen.getByText(/first admin user/)).toBeInTheDocument();
    expect(screen.getByText(/Everyone else joins a company by invitation only/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Business name'), 'Willow Creek Pottery');
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/auth/signup')).toBe(true));
    // The sign-up request has no company, so the name is not sent; setup picks it up.
    expect(calls.find((c) => c.path === '/api/auth/signup')?.body).not.toHaveProperty('businessName');
    expect(readPendingCompanyName()).toBe('Willow Creek Pottery');
  });

  it('checks the fields before sending', async () => {
    const user = userEvent.setup();
    const calls = stubEngine((req) => (path(req) === '/api/auth/meta' ? { body: M.meta } : undefined));
    renderPage();
    await fill(user, 'short');
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(await screen.findByText('Use at least 10 characters')).toBeInTheDocument();
    expect(calls.map((c) => c.path)).toEqual(['/api/auth/meta']);
  });

  it('shows the password on request', async () => {
    const user = userEvent.setup();
    stubEngine(() => ({ body: M.meta }));
    renderPage();
    const input = await screen.findByLabelText('Password');
    expect(input).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(input).toHaveAttribute('type', 'text');
  });

  it('hides the form when sign-up is turned off', async () => {
    stubEngine(() => ({ body: M.metaSignupDisabled }));
    renderPage();
    expect(
      await screen.findByText(
        'New accounts are turned off on this server. Ask your administrator for an invitation.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create company' })).not.toBeInTheDocument();
  });

  it('keeps the form, with a note, when sign-up is off but some emails are let in', async () => {
    const user = userEvent.setup();
    const calls = stubEngine((req) =>
      path(req) === '/api/auth/meta'
        ? { body: M.metaSignupExceptions }
        : { status: 400, body: M.error('SIGNUP_RESTRICTED_NOT_ALLOWED') },
    );
    renderPage();
    expect(
      await screen.findByText(/New accounts are limited to approved email addresses/),
    ).toBeInTheDocument();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(
      await screen.findByText('This server doesn’t accept sign-ups from that email.'),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/auth/signup')).toBe(true);
  });

  it('shows no note while sign-up is open', async () => {
    stubEngine(() => ({ body: M.meta }));
    renderPage();
    await screen.findByLabelText('Email');
    expect(screen.queryByText(/limited to approved email addresses/)).not.toBeInTheDocument();
  });

  it('SIGNUP_RESTRICTED says new accounts are off, not that the email is wrong', async () => {
    const user = userEvent.setup();
    stubEngine((req) =>
      path(req) === '/api/auth/meta' ? { body: M.meta } : { status: 400, body: M.error('SIGNUP_RESTRICTED') },
    );
    renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'New accounts are turned off on this server. Ask your administrator for an invitation.',
    );
    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('EMAIL_EXISTS lands on the email field with sign-in and reset links', async () => {
    const user = userEvent.setup();
    stubEngine((req) =>
      path(req) === '/api/auth/meta' ? { body: M.meta } : { status: 400, body: M.error('EMAIL_EXISTS') },
    );
    renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(
      await screen.findByText('An account already uses this email. Sign in or reset your password.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('link', { name: 'reset your password' })).toHaveAttribute(
      'href',
      '/forgot-password',
    );
  });

  it('SIGNUP_RESTRICTED_NOT_ALLOWED shows our wording', async () => {
    const user = userEvent.setup();
    stubEngine((req) =>
      path(req) === '/api/auth/meta'
        ? { body: M.meta }
        : { status: 400, body: M.error('SIGNUP_RESTRICTED_NOT_ALLOWED') },
    );
    renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(
      await screen.findByText('This server doesn’t accept sign-ups from that email.'),
    ).toBeInTheDocument();
  });

  it('shows the 429 text and an unknown code humanised', async () => {
    const user = userEvent.setup();
    let status = 429;
    stubEngine((req) =>
      path(req) === '/api/auth/meta'
        ? { body: M.meta }
        : { status, body: status === 429 ? { message: 'ThrottlerException' } : M.error('SOMETHING_NEW') },
    );
    renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Wait a minute and try again.',
    );
    status = 400;
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something new.');
  });

  it('a two-step challenge after sign-up goes on to the code page', async () => {
    const user = userEvent.setup();
    stubEngine((req) => {
      if (path(req) === '/api/auth/meta') return { body: M.meta };
      if (path(req) === '/api/auth/signup') return { status: 201, body: M.signupCreated };
      return { body: { two_factor_required: true, challenge_token: 'ch-1', available_methods: ['totp'] } };
    });
    const { router } = renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login/verify'));
    expect(getSession()).toBeNull();
    expect(loadChallenge()).toMatchObject({ purpose: 'verify', token: 'ch-1' });
    clearChallenge();
  });

  it('goes to the sign-in page when the sign-in answer after sign-up is unusable', async () => {
    const user = userEvent.setup();
    stubEngine((req) => {
      if (path(req) === '/api/auth/meta') return { body: M.meta };
      if (path(req) === '/api/auth/signup') return { status: 201, body: M.signupCreated };
      return { body: { two_factor_required: true } };
    });
    const { router } = renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(getSession()).toBeNull();
  });
});
