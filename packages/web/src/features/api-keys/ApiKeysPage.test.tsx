import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { ApiKeysPage } from './ApiKeysPage';
import { ADMIN_ONLY_KEYS } from './api-keys-logic';

const path = (req: Request) => new URL(req.url).pathname;

function engine(opts: { admin: boolean }) {
  let keys = [{ id: 1, name: 'Bookings sync', token: 'bc_ab12...', created_at: '2026-12-01T10:00:00.000Z' }];
  return stubEngine((req) => {
    const p = path(req);
    if (p === '/api/dashboard/boot')
      return {
        body: {
          abilities: opts.admin
            ? [{ subject: 'all', action: 'manage' }]
            : [{ subject: 'SaleInvoice', action: 'View' }],
        },
      };
    if (p === '/api/api-keys') return { body: keys };
    if (p === '/api/api-keys/generate') {
      keys = [
        ...keys,
        { id: 2, name: 'Reports', token: 'bc_cd34...', created_at: '2026-12-02T10:00:00.000Z' },
      ];
      return { status: 201, body: { id: 2, key: 'bc_cd34fullsecret' } };
    }
    if (p === '/api/api-keys/1/revoke') {
      keys = keys.filter((k) => k.id !== 1);
      return { body: { id: 1, revoked: true } };
    }
    return undefined;
  });
}

describe('API keys page', () => {
  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('a non-administrator sees only the admin note and no key is read', async () => {
    const calls = engine({ admin: false });
    renderRoute(ApiKeysPage, { routePath: '/settings/api-keys' });
    expect(await screen.findByRole('note')).toHaveTextContent(ADMIN_ONLY_KEYS);
    expect(screen.queryByRole('button', { name: 'Create API key' })).toBeNull();
    expect(calls.some((c) => c.path.startsWith('/api/api-keys'))).toBe(false);
  });

  it('a sample session is asked to sign in', async () => {
    setSession({ mode: 'demo', email: 'demo@example.test' } as never);
    renderRoute(ApiKeysPage, { routePath: '/settings/api-keys' });
    expect(await screen.findByRole('note')).toHaveTextContent('Sign in with an account');
  });

  it('lists keys, creates one and shows the secret once with a copy button', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const calls = engine({ admin: true });
    renderRoute(ApiKeysPage, { routePath: '/settings/api-keys' });
    const table = await screen.findByRole('table', { name: 'API keys' });
    expect(within(table).getByText('Bookings sync')).toBeInTheDocument();
    expect(within(table).getByText('bc_ab12...')).toBeInTheDocument();
    expect(within(table).getByText('Never')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'How keys work' })).toHaveTextContent(/acts as the person/);
    expect(document.body.textContent?.toLowerCase()).not.toMatch(/scope/);

    await user.click(screen.getByRole('button', { name: 'Create API key' }));
    let dialog = screen.getByRole('dialog', { name: 'Create API key' });
    await user.type(within(dialog).getByLabelText('Name'), 'Reports');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    dialog = await screen.findByRole('dialog', { name: 'Copy your API key' });
    expect(within(dialog).getByLabelText('API key')).toHaveValue('bc_cd34fullsecret');
    expect(calls.find((c) => c.path === '/api/api-keys/generate')?.body).toEqual({ name: 'Reports' });
    await user.click(within(dialog).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('bc_cd34fullsecret');
    expect(within(dialog).getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(await within(table).findByText('Reports')).toBeInTheDocument();
    expect(screen.queryByText('bc_cd34fullsecret')).toBeNull();
    expect(screen.queryByDisplayValue('bc_cd34fullsecret')).toBeNull();
  });

  it('asks before discarding a typed key name, and never after the key is created', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn() }, configurable: true });
    engine({ admin: true });
    renderRoute(ApiKeysPage, { routePath: '/settings/api-keys' });
    await user.click(await screen.findByRole('button', { name: 'Create API key' }));
    let dialog = screen.getByRole('dialog', { name: 'Create API key' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(confirm).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Create API key' }));
    dialog = screen.getByRole('dialog', { name: 'Create API key' });
    await user.type(within(dialog).getByLabelText('Name'), 'Reports');
    await user.keyboard('{Escape}');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Create API key' })).toBeInTheDocument();
    // The Cancel button is an explicit discard and does not ask again.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    confirm.mockClear();
    await user.click(screen.getByRole('button', { name: 'Create API key' }));
    dialog = screen.getByRole('dialog', { name: 'Create API key' });
    await user.type(within(dialog).getByLabelText('Name'), 'Reports');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    dialog = await screen.findByRole('dialog', { name: 'Copy your API key' });
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('revokes a key after confirmation', async () => {
    const user = userEvent.setup();
    const calls = engine({ admin: true });
    renderRoute(ApiKeysPage, { routePath: '/settings/api-keys' });
    await user.click(await screen.findByRole('button', { name: 'Revoke Bookings sync' }));
    const dialog = screen.getByRole('dialog', { name: 'Revoke API key Bookings sync?' });
    expect(calls.some((c) => c.path.endsWith('/revoke'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
    expect(await screen.findByText('API key revoked.')).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/api/api-keys/1/revoke')?.method).toBe('PUT');
    await waitFor(() => expect(screen.queryByText('Bookings sync')).toBeNull());
    expect(screen.getByText('No API keys yet.')).toBeInTheDocument();
  });
});
