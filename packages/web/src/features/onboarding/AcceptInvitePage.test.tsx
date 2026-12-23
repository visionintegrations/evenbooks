import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockOnboarding as M } from '@/mocks/api';
import { DEMO_SESSION, getSession, setSession } from '@/lib/auth/session';
import { clearChallenge, loadChallenge, saveChallenge } from '@/lib/auth/two-step';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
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
});
