import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getSession, setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { SecurityPage } from './SecurityPage';

const assertPasskey = vi.fn<(optionsJson: string) => Promise<string>>();
const createPasskey = vi.fn<(optionsJson: string) => Promise<string>>();
vi.mock('@/lib/auth/webauthn', async (orig) => ({
  ...(await orig<object>()),
  assertPasskey: (o: string) => assertPasskey(o),
  createPasskey: (o: string) => createPasskey(o),
}));

const laptop = {
  id: 7,
  name: 'Work laptop',
  backed_up: true,
  last_used_at: null,
  created_at: '2026-12-01T12:00:00Z',
};

interface Overview {
  credentials: unknown[];
  recovery_codes_remaining: number;
  has_password: boolean;
  totp_enabled: boolean;
}

/** A small engine: the passkey list plus the given handlers for writes. */
function engine(
  overview: Overview,
  writes: Record<string, (body: unknown) => { status?: number; body: unknown }>,
) {
  return stubEngine((req, body) => {
    const path = new URL(req.url).pathname;
    if (path === '/api/auth/two-factor') return { body: { enabled: overview.totp_enabled } };
    if (path === '/api/auth/two-factor/webauthn' && req.method === 'GET') {
      return { body: { ...overview, google_reauth_available: false } };
    }
    const handler = writes[`${req.method} ${path}`];
    return handler ? handler(body) : undefined;
  });
}

describe('Sign-in & security: passkeys (G36)', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org', email: 'a@example.com' });
    vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { get: vi.fn(), create: vi.fn() },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as { credentials?: unknown }).credentials;
    assertPasskey.mockReset();
    createPasskey.mockReset();
    setSession(null);
  });

  it('lists passkeys with name, synced badge, added and last-used dates; no classic-app text', async () => {
    engine(
      {
        credentials: [
          laptop,
          { ...laptop, id: 8, name: 'Phone', backed_up: false, last_used_at: '2026-12-10T00:00:00Z' },
        ],
        recovery_codes_remaining: 10,
        has_password: true,
        totp_enabled: false,
      },
      {},
    );
    renderRoute(SecurityPage);
    const list = await screen.findByRole('list', { name: 'Your passkeys' });
    const rows = within(list).getAllByTestId('passkey-row');
    expect(rows[0]).toHaveTextContent('Work laptop');
    expect(rows[0]).toHaveTextContent('Synced');
    expect(rows[0]).toHaveTextContent(/Added .*2026/);
    expect(rows[0]).toHaveTextContent('Never used');
    expect(rows[1]).not.toHaveTextContent('Synced');
    expect(rows[1]).toHaveTextContent(/Last used .*2026/);
    expect(screen.queryByText(/classic app/)).not.toBeInTheDocument();
  });

  it('adds a first passkey with the password only and shows the recovery codes once', async () => {
    createPasskey.mockResolvedValue('{"made":1}');
    const calls = engine(
      { credentials: [], recovery_codes_remaining: 0, has_password: true, totp_enabled: false },
      {
        'POST /api/auth/two-factor/webauthn/register/start': () => ({
          body: { challenge_token: 'r1', options_json: '{"c":1}' },
        }),
        'POST /api/auth/two-factor/webauthn/register/confirm': () => ({
          body: { credential: { id: 1, name: 'My laptop' }, recovery_codes: ['aaaa-bbbb-cccc-dddd'] },
        }),
      },
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);
    await user.click(await screen.findByRole('button', { name: 'Add a passkey' }));
    const dialog = await screen.findByRole('dialog');
    // No two-step yet: no second factor asked.
    expect(within(dialog).queryByText('Also confirm with')).not.toBeInTheDocument();
    const name = within(dialog).getByLabelText('Name for this passkey');
    await user.clear(name);
    await user.type(name, 'My laptop');
    await user.type(within(dialog).getByLabelText('Your password'), 'pw');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('list', { name: 'Recovery codes' })).toHaveTextContent(
      'aaaa-bbbb-cccc-dddd',
    );
    expect(createPasskey).toHaveBeenCalledWith('{"c":1}');
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { password: 'pw' },
      { challenge_token: 'r1', name: 'My laptop', credential_json: '{"made":1}' },
    ]);
    await user.click(screen.getByRole('checkbox', { name: /I saved my recovery codes/ }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  }, 20000);

  it('adding another passkey asks for a second factor; a recovery code works', async () => {
    createPasskey.mockResolvedValue('{}');
    const calls = engine(
      { credentials: [laptop], recovery_codes_remaining: 9, has_password: true, totp_enabled: false },
      {
        'POST /api/auth/two-factor/webauthn/register/start': () => ({
          body: { challenge_token: 'r1', options_json: '{}' },
        }),
        'POST /api/auth/two-factor/webauthn/register/confirm': () => ({
          body: { credential: { id: 2, name: 'X' } },
        }),
      },
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);
    await user.click(await screen.findByRole('button', { name: 'Add a passkey' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: 'A passkey you already have' })).toBeChecked();
    expect(within(dialog).queryByRole('radio', { name: /authenticator app/ })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: 'A recovery code' }));
    await user.type(within(dialog).getByLabelText('Your password'), 'pw');
    await user.type(within(dialog).getByLabelText('Recovery code'), 'AAAA-BBBB-CCCC-DDDD');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls.find((c) => c.path.endsWith('/register/start'))?.body).toEqual({
      password: 'pw',
      recovery_code: 'aaaa-bbbb-cccc-dddd',
    });
    expect(await screen.findByText('Passkey added.')).toBeInTheDocument();
  }, 20000);

  it('a device that already has a passkey gets our message and the dialog stays open', async () => {
    createPasskey.mockRejectedValue(new DOMException('exists', 'InvalidStateError'));
    engine(
      { credentials: [], recovery_codes_remaining: 0, has_password: true, totp_enabled: false },
      {
        'POST /api/auth/two-factor/webauthn/register/start': () => ({
          body: { challenge_token: 'r1', options_json: '{}' },
        }),
      },
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);
    await user.click(await screen.findByRole('button', { name: 'Add a passkey' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Your password'), 'pw');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    expect(
      await within(dialog).findByText('This device already has a passkey for this account.'),
    ).toBeInTheDocument();
  });

  it('a wrong password is shown in the dialog, which stays open', async () => {
    engine(
      { credentials: [], recovery_codes_remaining: 0, has_password: true, totp_enabled: false },
      {
        'POST /api/auth/two-factor/webauthn/register/start': () => ({
          status: 400,
          body: {
            errors: [{ type: 'TWO_FACTOR_VERIFICATION_FAILED', message: 'The password is not correct.' }],
          },
        }),
      },
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);
    await user.click(await screen.findByRole('button', { name: 'Add a passkey' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Your password'), 'wrong');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    expect(await within(dialog).findByText(/password or code didn’t match/)).toBeInTheDocument();
    expect(createPasskey).not.toHaveBeenCalled();
  });

  it('renames inline (1 to 100 characters)', async () => {
    const calls = engine(
      { credentials: [laptop], recovery_codes_remaining: 10, has_password: true, totp_enabled: false },
      { 'PATCH /api/auth/two-factor/webauthn/7': (b) => ({ body: { ...laptop, ...(b as object) } }) },
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);
    await user.click(await screen.findByRole('button', { name: 'Rename Work laptop' }));
    const input = screen.getByLabelText('Passkey name');
    await user.clear(input);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a name for this passkey.')).toBeInTheDocument();
    await user.type(input, 'Home desktop');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Passkey name')).not.toBeInTheDocument());
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: 'Home desktop' });
  });

  it('removes the last passkey with the passkey itself and keeps this session with the fresh token', async () => {
    assertPasskey.mockResolvedValue('{"a":1}');
    const calls = engine(
      { credentials: [laptop], recovery_codes_remaining: 10, has_password: true, totp_enabled: false },
      {
        'POST /api/auth/two-factor/webauthn/7/delete/start': () => ({
          body: { challenge_token: 'd1', options_json: '{"d":1}' },
        }),
        'POST /api/auth/two-factor/webauthn/7/delete': () => ({ body: { access_token: 'tok-fresh' } }),
      },
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);
    await user.click(await screen.findByRole('button', { name: 'Remove Work laptop' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Remove “Work laptop”?');
    await user.type(within(dialog).getByLabelText('Your password'), 'pw');
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(getSession()?.token).toBe('tok-fresh'));
    expect(calls.find((c) => c.path.endsWith('/7/delete'))?.body).toEqual({
      password: 'pw',
      challenge_token: 'd1',
      credential_json: '{"a":1}',
    });
    expect(await screen.findByText(/Two-step verification is off/)).toBeInTheDocument();
  });

  it('shows the company rule when the last method cannot be removed', async () => {
    assertPasskey.mockResolvedValue('{}');
    engine(
      { credentials: [laptop], recovery_codes_remaining: 10, has_password: true, totp_enabled: false },
      {
        'POST /api/auth/two-factor/webauthn/7/delete/start': () => ({
          body: { challenge_token: 'd1', options_json: '{}' },
        }),
        'POST /api/auth/two-factor/webauthn/7/delete': () => ({
          status: 400,
          body: { errors: [{ type: 'WEBAUTHN_LAST_METHOD_REQUIRED' }] },
        }),
      },
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);
    await user.click(await screen.findByRole('button', { name: 'Remove Work laptop' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Your password'), 'pw');
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(
      await within(dialog).findByText(
        'Your company requires two-step verification. Add another method first.',
      ),
    ).toBeInTheDocument();
    expect(getSession()?.token).toBe('tok');
  });

  it('closing the browser prompt while removing shows nothing', async () => {
    assertPasskey.mockRejectedValue(new DOMException('closed', 'NotAllowedError'));
    engine(
      { credentials: [laptop], recovery_codes_remaining: 10, has_password: true, totp_enabled: true },
      {
        'POST /api/auth/two-factor/webauthn/7/delete/start': () => ({
          body: { challenge_token: 'd1', options_json: '{}' },
        }),
      },
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);
    await user.click(await screen.findByRole('button', { name: 'Remove Work laptop' }));
    const dialog = await screen.findByRole('dialog');
    // With an authenticator app on, that is offered too.
    expect(
      within(dialog).getByRole('radio', { name: 'Code from your authenticator app' }),
    ).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Your password'), 'pw');
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Remove' })).toBeEnabled());
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('without WebAuthn in the browser there is no add button, only a note', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    engine({ credentials: [], recovery_codes_remaining: 0, has_password: true, totp_enabled: false }, {});
    renderRoute(SecurityPage);
    expect(await screen.findByText(/This browser can’t make passkeys/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a passkey' })).not.toBeInTheDocument();
  });
});
