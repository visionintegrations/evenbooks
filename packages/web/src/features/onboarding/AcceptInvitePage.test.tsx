import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockOnboarding as M } from '@/mocks/api';
import { openInvitedCompany } from '@/lib/auth/invited-company';
import { DEMO_SESSION, getSession, setSession } from '@/lib/auth/session';
import { clearChallenge, loadChallenge, saveChallenge } from '@/lib/auth/two-step';
import { renderRoute } from '@/test/render-route';
import { stubEngine, type Route } from '@/test/stub-engine';
import { AcceptInvitePage } from './AcceptInvitePage';

// These pages chain several requests (and a router navigation); give slow CI machines room.
configure({ asyncUtilTimeout: 5000 });

const path = (req: Request) => new URL(req.url).pathname;
const renderPage = () =>
  renderRoute(() => <AcceptInvitePage />, {
    routePath: '/auth/invite/$token/accept',
    url: '/auth/invite/inv-1/accept',
  });

describe('<AcceptInvitePage />', () => {
  beforeEach(() => setSession(null)); // a signed-out page
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
    clearChallenge();
  });

  it('shows the company and email, joins, signs in and goes on', async () => {
    const user = userEvent.setup();
    const calls = stubEngine((req) => {
      if (path(req) === '/api/invite/check/inv-1') return { body: M.inviteCheck };
      if (path(req) === '/api/invite/accept/inv-1') return { body: { message: 'ok' } };
      if (path(req) === '/api/auth/signin') return { body: { ...M.signin, organization_id: 'org-owner' } };
      return undefined;
    });
    const { router } = renderPage();
    expect(await screen.findByRole('heading', { name: 'Join Willow Creek Pottery' })).toBeInTheDocument();
    expect(
      screen.getByText('You were invited to join Willow Creek Pottery as sam.reed@example.test.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('sam.reed@example.test');
    expect(screen.getByLabelText('Email')).toHaveAttribute('readonly');
    await user.type(screen.getByLabelText('First name'), 'Sam');
    await user.type(screen.getByLabelText('Last name'), 'Reed');
    await user.type(screen.getByLabelText('Password'), 'join-password-1');
    await user.click(screen.getByRole('button', { name: 'Join company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    expect(calls.find((c) => c.path === '/api/invite/accept/inv-1')?.body).toEqual({
      firstName: 'Sam',
      lastName: 'Reed',
      password: 'join-password-1',
    });
    expect(calls.find((c) => c.path === '/api/auth/signin')?.body).toEqual({
      email: 'sam.reed@example.test',
      password: 'join-password-1',
    });
    expect(getSession()).toMatchObject({ organizationId: 'org-owner', email: 'sam.reed@example.test' });
  });

  it('shows our message for an invalid or expired invitation', async () => {
    stubEngine(() => ({ status: 400, body: M.error('INVITE_TOKEN_INVALID') }));
    renderPage();
    expect(
      await screen.findByText(
        'This invitation is no longer valid. Ask the person who invited you to send a new one.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join company' })).not.toBeInTheDocument();
  });

  it('shows the same message when the invitation expires before accepting', async () => {
    const user = userEvent.setup();
    stubEngine((req) =>
      req.method === 'GET' ? { body: M.inviteCheck } : { status: 400, body: M.error('INVITE_TOKEN_INVALID') },
    );
    renderPage();
    await user.type(await screen.findByLabelText('First name'), 'Sam');
    await user.type(screen.getByLabelText('Last name'), 'Reed');
    await user.type(screen.getByLabelText('Password'), 'join-password-1');
    await user.click(screen.getByRole('button', { name: 'Join company' }));
    expect(await screen.findByRole('heading', { name: 'Invitation not valid' })).toBeInTheDocument();
  });

  it('a company that requires two-step sends the new member to the setup page with the challenge', async () => {
    const user = userEvent.setup();
    stubEngine((req) => {
      if (path(req) === '/api/invite/check/inv-1') return { body: M.inviteCheck };
      if (path(req) === '/api/invite/accept/inv-1') return { body: { message: 'ok' } };
      return {
        body: { two_factor_setup_required: true, challenge_token: 'ch-1', available_methods: ['totp'] },
      };
    });
    const { router } = renderPage();
    await user.type(await screen.findByLabelText('First name'), 'Sam');
    await user.type(screen.getByLabelText('Last name'), 'Reed');
    await user.type(screen.getByLabelText('Password'), 'join-password-1');
    await user.click(screen.getByRole('button', { name: 'Join company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login/setup'));
    expect(getSession()).toBeNull();
    expect(loadChallenge()).toMatchObject({ purpose: 'setup', token: 'ch-1' });
  });

  it('sends the user to sign in when the sign-in answer after joining is unusable', async () => {
    const user = userEvent.setup();
    stubEngine((req) => {
      if (path(req) === '/api/invite/check/inv-1') return { body: M.inviteCheck };
      if (path(req) === '/api/invite/accept/inv-1') return { body: { message: 'ok' } };
      return { body: { two_factor_required: true } };
    });
    const { router } = renderPage();
    await user.type(await screen.findByLabelText('First name'), 'Sam');
    await user.type(screen.getByLabelText('Last name'), 'Reed');
    await user.type(screen.getByLabelText('Password'), 'join-password-1');
    await user.click(screen.getByRole('button', { name: 'Join company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('clears an old saved two-step challenge when someone already signed in accepts (M8 P1b)', async () => {
    const user = userEvent.setup();
    setSession(DEMO_SESSION);
    saveChallenge({
      purpose: 'verify',
      token: 'stale-ch',
      expiresAt: Date.now() + 60_000,
      methods: ['totp'],
      email: 'someone.else@example.test',
    });
    stubEngine((req) => {
      if (path(req) === '/api/invite/check/inv-1') return { body: M.inviteCheck };
      if (path(req) === '/api/invite/accept/inv-1') return { body: { message: 'ok' } };
      // An unusable sign-in answer: nothing new is saved, so only the clear on accept can remove the old one.
      return { body: { two_factor_required: true } };
    });
    const { router } = renderPage();
    await user.type(await screen.findByLabelText('First name'), 'Sam');
    await user.type(screen.getByLabelText('Last name'), 'Reed');
    await user.type(screen.getByLabelText('Password'), 'join-password-1');
    expect(loadChallenge()).toMatchObject({ token: 'stale-ch' });
    await user.click(screen.getByRole('button', { name: 'Join company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(loadChallenge()).toBeNull();
  });

  it('leaves a saved two-step challenge alone when a signed-out user accepts', async () => {
    const user = userEvent.setup();
    saveChallenge({
      purpose: 'verify',
      token: 'kept-ch',
      expiresAt: Date.now() + 60_000,
      methods: ['totp'],
      email: 'someone.else@example.test',
    });
    stubEngine((req) => {
      if (path(req) === '/api/invite/check/inv-1') return { body: M.inviteCheck };
      if (path(req) === '/api/invite/accept/inv-1') return { body: { message: 'ok' } };
      // Unusable sign-in answer: nothing new is saved, so the old challenge shows whether the page cleared it.
      return { body: { two_factor_required: true } };
    });
    const { router } = renderPage();
    expect(getSession()).toBeNull();
    await user.type(await screen.findByLabelText('First name'), 'Sam');
    await user.type(screen.getByLabelText('Last name'), 'Reed');
    await user.type(screen.getByLabelText('Password'), 'join-password-1');
    await user.click(screen.getByRole('button', { name: 'Join company' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(loadChallenge()).toMatchObject({ token: 'kept-ch' });
  });

  describe('a person who already has a login', () => {
    const EMAIL = 'sam.reed@example.test';
    const API = { mode: 'api' as const, token: 'tok', organizationId: 'org-old', email: EMAIL };
    const check = (mode: string) => ({ ...M.inviteCheck, requires_signin: true, accept_mode: mode });
    const refuse = (type: string) => ({ status: 403, body: M.error(type) });
    const engine = (mode: string, other: (req: Request) => ReturnType<Route> = () => undefined) =>
      stubEngine((req) => (path(req) === '/api/invite/check/inv-1' ? { body: check(mode) } : other(req)));
    const joinName = 'Join Willow Creek Pottery';

    afterEach(() => sessionStorage.clear());

    it('join, signed out: goes to sign in and comes back to the invitation', async () => {
      const user = userEvent.setup();
      engine('join');
      const { router } = renderPage();
      await user.click(await screen.findByRole('button', { name: 'Sign in to join Willow Creek Pottery' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
      expect(router.state.location.search).toEqual({ redirect: '/auth/invite/inv-1/accept' });
      expect(screen.queryByLabelText('First name')).not.toBeInTheDocument();
    });

    it('join, signed in: one button joins, switches company and opens its dashboard', async () => {
      const user = userEvent.setup();
      setSession(API);
      const calls = engine('join', (req) =>
        path(req) === '/api/invite/join/inv-1' ? { body: { organization_id: 'org-new' } } : undefined,
      );
      const { router } = renderPage();
      await user.click(await screen.findByRole('button', { name: joinName }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
      expect(getSession()).toMatchObject({ organizationId: 'org-new', token: 'tok' });
      expect(calls.some((c) => c.path === '/api/invite/join/inv-1')).toBe(true);
    });

    it('join as someone else: says so and signs out to continue', async () => {
      const user = userEvent.setup();
      setSession({ ...API, email: 'other@example.test' });
      engine('join');
      const { router } = renderPage();
      expect(
        await screen.findByText(`You are signed in as other@example.test, not as ${EMAIL}.`),
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Sign out and continue' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
      expect(router.state.location.search).toEqual({ redirect: '/auth/invite/inv-1/accept' });
      expect(getSession()).toBeNull();
    });

    it.each([
      [
        'INVITE_OTHER_ACCOUNT',
        'This invitation was sent to another account. Sign out, then sign in with that one.',
      ],
      [
        'INVITE_ACCOUNT_INACTIVE',
        'This account is turned off, so it can’t join a company. Ask your administrator.',
      ],
      ['INVITE_PASSWORD_REQUIRED', 'Choose a new password for this account before joining.'],
    ])('join refused with %s: a plain sentence', async (code, text) => {
      const user = userEvent.setup();
      setSession(API);
      engine('join', () => refuse(code));
      renderPage();
      await user.click(await screen.findByRole('button', { name: joinName }));
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(getSession()).toMatchObject({ organizationId: 'org-old' });
    });

    it('join refused as already a member, signed in: the company switcher and a link Home', async () => {
      const user = userEvent.setup();
      setSession(API);
      engine('join', () => refuse('INVITE_ALREADY_MEMBER'));
      renderPage();
      await user.click(await screen.findByRole('button', { name: joinName }));
      expect(await screen.findByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/dashboard');
      expect(screen.getByRole('alert')).toHaveTextContent('Open it from the company switcher.');
      expect(screen.queryByText(/Sign in to open it/)).not.toBeInTheDocument();
    });

    it('set_password as someone else: signs out and stays on the new password form', async () => {
      const user = userEvent.setup();
      setSession({ ...API, email: 'other@example.test' });
      engine('set_password');
      const { router } = renderPage();
      await user.click(await screen.findByRole('button', { name: 'Sign out and continue' }));
      expect(await screen.findByLabelText('New password')).toBeInTheDocument();
      expect(getSession()).toBeNull();
      expect(router.state.location.pathname).toBe('/auth/invite/inv-1/accept');
    });

    it('"This invitation is mine" joins once however often it is clicked', async () => {
      const user = userEvent.setup();
      setSession({ ...API, email: 'other@example.test' });
      const calls = engine('join', (req) =>
        path(req) === '/api/invite/join/inv-1' ? { body: { organization_id: 'org-new' } } : undefined,
      );
      const { router } = renderPage();
      await user.dblClick(await screen.findByRole('button', { name: /This invitation is mine/ }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
      expect(calls.filter((c) => c.path === '/api/invite/join/inv-1')).toHaveLength(1);
    });

    const setPassword = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(await screen.findByLabelText('New password'), 'new-password-1');
      await user.click(screen.getByRole('button', { name: 'Set password and join' }));
    };

    it('set_password: claims, signs in and opens the joined company', async () => {
      const user = userEvent.setup();
      const calls = engine('set_password', (req) => {
        if (path(req) === '/api/invite/claim/inv-1') return { body: { organization_id: 'org-new' } };
        if (path(req) === '/api/auth/signin') return { body: { ...M.signin, organization_id: 'org-own' } };
        return undefined;
      });
      const { router } = renderPage();
      expect(await screen.findByText(/choose a new password/)).toBeInTheDocument();
      await setPassword(user);
      await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
      expect(calls.find((c) => c.path === '/api/invite/claim/inv-1')?.body).toEqual({
        password: 'new-password-1',
      });
      expect(getSession()).toMatchObject({ organizationId: 'org-new', email: EMAIL });
    });

    it('set_password with two-step: remembers the company for after the code', async () => {
      const user = userEvent.setup();
      engine('set_password', (req) =>
        path(req) === '/api/invite/claim/inv-1'
          ? { body: { organization_id: 'org-new' } }
          : {
              body: { two_factor_setup_required: true, challenge_token: 'ch-1', available_methods: ['totp'] },
            },
      );
      const { router } = renderPage();
      await setPassword(user);
      await waitFor(() => expect(router.state.location.pathname).toBe('/login/setup'));
      expect(openInvitedCompany({ ...API, organizationId: 'org-own' }).organizationId).toBe('org-new');
    });

    it('set_password refused because the server wants an administrator', async () => {
      const user = userEvent.setup();
      engine('set_password', () => refuse('INVITE_ADMIN_REQUIRED'));
      renderPage();
      await setPassword(user);
      expect(
        await screen.findByText('Ask the administrator of this server to help you accept this invitation.'),
      ).toBeInTheDocument();
    });

    it('contact_admin: a plain message and no form', async () => {
      engine('contact_admin');
      renderPage();
      expect(
        await screen.findByText('Ask the administrator of this server to help you accept this invitation.'),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('confirm_email: points to the password reset', async () => {
      engine('confirm_email');
      renderPage();
      expect(await screen.findByRole('link', { name: 'Reset its password' })).toHaveAttribute(
        'href',
        '/forgot-password',
      );
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
  });
});
