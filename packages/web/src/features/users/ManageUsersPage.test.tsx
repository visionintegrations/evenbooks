import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { ManageUsersPage } from './ManageUsersPage';
import { ADMIN_ONLY } from './user-rules';

const path = (req: Request) => new URL(req.url).pathname;

const row = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  first_name: 'Pat',
  last_name: `Member${id}`,
  full_name: `Pat Member${id}`,
  email: `pat${id}@example.test`,
  active: true,
  system_user_id: id * 10,
  role_id: 2,
  role_name: 'Staff',
  role_slug: 'staff',
  is_invite_accepted: true,
  is_owner: false,
  ...over,
});

const USERS = [
  row(1, { is_owner: true, role_id: 1, role_name: 'Admin', role_slug: 'admin' }),
  row(2),
  row(3, {
    first_name: null,
    last_name: null,
    full_name: null,
    system_user_id: null,
    is_invite_accepted: false,
    email: 'invited@example.test',
  }),
];

function engine(opts: { admin: boolean; meId: number }) {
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
    if (p === '/api/auth/account')
      return { body: { id: opts.meId, first_name: 'Pat', last_name: 'X', email: 'me@example.test' } };
    if (p === '/api/users') return { body: USERS };
    if (p === '/api/roles')
      return {
        body: [
          { id: 1, slug: 'admin', name: 'Admin', predefined: true, permissions: [] },
          { id: 2, slug: 'staff', name: 'Staff', predefined: true, permissions: [] },
        ],
      };
    if (p === '/api/ob/users/security')
      return opts.admin
        ? {
            body: {
              users: [
                { user_id: 10, email: 'pat1@example.test', two_factor_enabled: true },
                { user_id: 20, email: 'pat2@example.test', two_factor_enabled: false },
              ],
            },
          }
        : { status: 403, body: { statusCode: 403, message: 'Forbidden' } };
    return undefined;
  });
}

describe('Manage users', () => {
  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('a non-admin sees the list read-only: banner, disabled actions, no two-step column', async () => {
    const calls = engine({ admin: false, meId: 20 });
    renderRoute(ManageUsersPage, { routePath: '/settings/users' });
    expect(await screen.findByRole('note')).toHaveTextContent(ADMIN_ONLY);
    const table = await screen.findByRole('table', { name: 'Users' });
    expect(within(table).getByText('Pat Member1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add user' })).toBeDisabled();
    // Own row: Edit goes to My profile and stays enabled; the owner's row is locked.
    expect(screen.getByRole('button', { name: 'Edit Pat Member2' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Edit Pat Member1' })).toBeDisabled();
    expect(within(table).queryByText('Two-step')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Roles' })).toBeNull();
    expect(calls.some((c) => c.path === '/api/ob/users/security')).toBe(false);
  });

  it('an admin sees the owner badge, the invited row and the two-step column', async () => {
    engine({ admin: true, meId: 10 });
    renderRoute(ManageUsersPage, { routePath: '/settings/users' });
    const table = await screen.findByRole('table', { name: 'Users' });
    expect(await within(table).findByRole('link', { name: 'Manage two-step' })).toHaveAttribute(
      'href',
      '/settings?tab=advanced',
    );
    expect(within(table).getByText('Owner')).toBeInTheDocument();
    expect(within(table).getByText('Invitation sent')).toBeInTheDocument();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add user' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Edit Pat Member2' })).toBeEnabled();
    expect(screen.getByRole('tab', { name: 'Roles' })).toBeInTheDocument();
    const pat2 = screen.getByTestId('user-row-pat2@example.test');
    expect(within(pat2).getByText('Off')).toBeInTheDocument();
  });

  it('shows an expired invitation as its own status, and Invited again after a resend', async () => {
    let expired = true;
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/dashboard/boot') return { body: { abilities: [{ subject: 'all', action: 'manage' }] } };
      if (p === '/api/auth/account')
        return { body: { id: 10, first_name: 'Pat', last_name: 'X', email: 'me@example.test' } };
      if (p === '/api/users') return { body: [USERS[0], { ...USERS[2], is_invite_expired: expired }] };
      if (p === '/api/roles') return { body: [] };
      if (p === '/api/ob/users/security') return { body: { users: [] } };
      if (p.startsWith('/api/invite/')) {
        expired = false;
        return { body: {} };
      }
      return undefined;
    });
    renderRoute(ManageUsersPage, { routePath: '/settings/users' });
    const pendingRow = await screen.findByTestId('user-row-invited@example.test');
    expect(within(pendingRow).getByText('Invitation expired')).toBeInTheDocument();
    expect(within(pendingRow).getByText('The invitation link no longer works')).toBeInTheDocument();
    expect(within(pendingRow).queryByText('Active')).toBeNull();
    expect(within(pendingRow).queryByText('Invited')).toBeNull();
    expect(within(pendingRow).queryByText('Off')).toBeNull();

    const user = userEvent.setup();
    await user.click(
      within(pendingRow).getByRole('button', { name: 'More actions for invited@example.test' }),
    );
    expect(screen.getByRole('menuitem', { name: 'Cancel invitation' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Resend invitation' }));

    expect(await within(pendingRow).findByText('Invited')).toBeInTheDocument();
    expect(within(pendingRow).getByText('Invitation sent')).toBeInTheDocument();
    expect(within(pendingRow).queryByText('Invitation expired')).toBeNull();
  });

  it('shows how the user is after a delete that failed halfway', async () => {
    let active = true;
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/dashboard/boot') return { body: { abilities: [{ subject: 'all', action: 'manage' }] } };
      if (p === '/api/auth/account')
        return { body: { id: 10, first_name: 'Pat', last_name: 'X', email: 'me@example.test' } };
      if (p === '/api/users') return { body: [USERS[0], { ...USERS[1], active }] };
      if (p === '/api/roles') return { body: [] };
      if (p === '/api/ob/users/security') return { body: { users: [] } };
      if (p === '/api/users/2' && req.method === 'DELETE') {
        active = false;
        return { status: 500, body: { message: 'Internal server error' } };
      }
      return undefined;
    });
    renderRoute(ManageUsersPage, { routePath: '/settings/users' });
    const pat2 = await screen.findByTestId('user-row-pat2@example.test');
    expect(within(pat2).getByText('Active')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(within(pat2).getByRole('button', { name: 'More actions for Pat Member2' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete user' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete user' }));

    expect(await within(pat2).findByText('Inactive')).toBeInTheDocument();
    // The dialog stays, with the reason, to try again.
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Delete user' })).toBeEnabled();
  });
});
