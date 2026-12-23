import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { stubEngine } from '@/test/stub-engine';
import { engineMembers as E, mapSchema, mapTeamUser, INVITE_EMAIL_EXISTS } from './members';

const path = (req: Request) => new URL(req.url).pathname;

const rawUser = {
  id: 4,
  first_name: 'Robin',
  last_name: 'Ash',
  email: 'robin.ash@example.test',
  active: true,
  system_user_id: 40,
  role_id: 2,
  invited_at: '2026-12-01T10:00:00.000Z',
  invite_accepted_at: '2026-12-01T11:00:00.000Z',
  is_invite_accepted: true,
  full_name: 'Robin Ash',
  role_name: 'Staff',
  role_slug: 'staff',
  role_description: 'Day to day',
  is_owner: false,
};

describe('engine members calls (wire shape)', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'robin.ash@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('lists users, normalising snake_case and the status', async () => {
    stubEngine((req) =>
      path(req) === '/api/users'
        ? {
            body: [
              rawUser,
              { ...rawUser, id: 5, active: false, is_owner: true },
              {
                ...rawUser,
                id: 6,
                first_name: null,
                last_name: null,
                full_name: null,
                system_user_id: null,
                is_invite_accepted: false,
                invite_accepted_at: null,
              },
            ],
          }
        : undefined,
    );
    const users = await E.listUsers();
    expect(users[0]).toEqual({
      id: 4,
      systemUserId: 40,
      firstName: 'Robin',
      lastName: 'Ash',
      fullName: 'Robin Ash',
      email: 'robin.ash@example.test',
      roleId: 2,
      roleName: 'Staff',
      roleSlug: 'staff',
      status: 'active',
      isOwner: false,
      invitedAt: '2026-12-01T10:00:00.000Z',
    });
    expect(users[1]).toMatchObject({ status: 'inactive', isOwner: true });
    expect(users[2]).toMatchObject({ status: 'invited', fullName: '', systemUserId: null });
  });

  it('edits a user with a camelCase body', async () => {
    const calls = stubEngine((req) => (path(req) === '/api/users/4' ? { body: { id: 4 } } : undefined));
    await E.editUser(4, {
      firstName: ' Robin ',
      lastName: 'Ash',
      email: 'robin.ash@example.test',
      roleId: 3,
    });
    expect(calls[0]).toMatchObject({
      method: 'PUT',
      path: '/api/users/4',
      body: { firstName: 'Robin', lastName: 'Ash', email: 'robin.ash@example.test', roleId: 3 },
    });
  });

  it('deletes, activates, inactivates and resends on the right routes', async () => {
    const calls = stubEngine(() => ({ body: { id: 4 } }));
    await E.deleteUser(4);
    await E.activateUser(4);
    await E.inactivateUser(4);
    await E.resendInvite(4);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'DELETE /api/users/4',
      'PUT /api/users/4/activate',
      'PUT /api/users/4/inactivate',
      'POST /api/invite/users/4/resend',
    ]);
  });

  it('invites with email and role id', async () => {
    const calls = stubEngine(() => ({ body: { invited_user: {} } }));
    await E.inviteUser({ email: ' new@example.test ', roleId: 2 });
    expect(calls[0]).toMatchObject({
      method: 'PATCH',
      path: '/api/invite',
      body: { email: 'new@example.test', roleId: 2 },
    });
  });

  it('rewords EMAIL_EXISTS on invite and USER_NOT_FOUND on member calls', async () => {
    stubEngine((req) =>
      path(req) === '/api/invite'
        ? { status: 400, body: { errors: [{ type: 'EMAIL_EXISTS' }] } }
        : { status: 404, body: { errors: [{ type: 'USER_NOT_FOUND' }] } },
    );
    const invite = await E.inviteUser({ email: 'x@example.test', roleId: 2 }).catch((e) => e);
    expect(invite).toBeInstanceOf(ApiError);
    expect(invite.message).toBe(INVITE_EMAIL_EXISTS);
    expect(invite.fieldErrors.email).toBe(INVITE_EMAIL_EXISTS);
    const missing = await E.deleteUser(9).catch((e) => e);
    expect(missing.message).toBe('This user no longer exists. Refresh the list.');
    expect(missing.codes).toEqual(['USER_NOT_FOUND']);
  });

  it('lists roles and reads the permissions schema with readable labels', async () => {
    stubEngine((req) => {
      if (path(req) === '/api/roles')
        return {
          body: [
            {
              id: 1,
              slug: 'admin',
              name: 'Admin',
              description: 'All',
              predefined: true,
              permissions: [],
            },
            {
              id: 3,
              slug: 'bookkeeper',
              name: 'Bookkeeper',
              description: null,
              predefined: false,
              permissions: [{ id: 30, subject: 'SaleInvoice', ability: 'View', value: 1 }],
            },
          ],
        };
      if (path(req) === '/api/roles/permissions/schema')
        return {
          body: [
            {
              subject: 'SaleInvoice',
              subject_label: 'ability.sale_invoices',
              abilities: [{ key: 'View', label: 'ability.view', default: true }],
              extra_abilities: [{ key: 'refund', label: 'ability.refund' }],
            },
          ],
        };
      return undefined;
    });
    const roles = await E.listRoles();
    expect(roles[1]).toEqual({
      id: 3,
      slug: 'bookkeeper',
      name: 'Bookkeeper',
      description: '',
      predefined: false,
      permissions: [{ id: 30, subject: 'SaleInvoice', ability: 'View', value: true }],
    });
    expect(await E.permissionsSchema()).toEqual([
      {
        subject: 'SaleInvoice',
        label: 'Invoices',
        abilities: [
          { key: 'View', label: 'View', default: true },
          { key: 'refund', label: 'Refund', default: false },
        ],
      },
    ]);
  });

  it('creates and edits roles with the stored permission ids', async () => {
    const calls = stubEngine((req) =>
      req.method === 'POST' ? { body: { data: { id: 7 } } } : { body: { data: { id: 3 } } },
    );
    expect(
      await E.createRole({
        name: ' Bookkeeper ',
        description: 'Books',
        permissions: [{ subject: 'Bill', ability: 'View', value: false }],
      }),
    ).toEqual({ id: 7 });
    await E.editRole(3, {
      name: 'Bookkeeper',
      description: '',
      permissions: [{ subject: 'Bill', ability: 'View', value: true, permissionId: 30 }],
    });
    await E.deleteRole(3);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/roles',
      body: {
        roleName: 'Bookkeeper',
        roleDescription: 'Books',
        permissions: [{ subject: 'Bill', ability: 'View', value: false }],
      },
    });
    expect(calls[1]).toMatchObject({
      method: 'PUT',
      path: '/api/roles/3',
      body: { permissions: [{ subject: 'Bill', ability: 'View', value: true, permissionId: 30 }] },
    });
    expect(calls[2]).toMatchObject({ method: 'DELETE', path: '/api/roles/3' });
  });

  it('changes the password and returns the new token', async () => {
    const calls = stubEngine((req) =>
      path(req) === '/api/ob/auth/password' ? { body: { changed: true, token: 'new-tok' } } : undefined,
    );
    expect(await E.changePassword('old-pass-123', 'new-pass-456')).toEqual({
      token: 'new-tok',
      signInRequired: false,
    });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      body: { currentPassword: 'old-pass-123', newPassword: 'new-pass-456' },
    });
  });

  it('says when a password change needs a new sign-in', async () => {
    stubEngine((req) =>
      path(req) === '/api/ob/auth/password' ? { body: { changed: true, sign_in_required: true } } : undefined,
    );
    expect(await E.changePassword('old-pass-123', 'new-pass-456')).toEqual({
      token: null,
      signInRequired: true,
    });
  });

  it('maps a wrong current password to its field and 429 to the wait message', async () => {
    let status = 400;
    stubEngine(() =>
      status === 429
        ? { status, body: { statusCode: 429, message: 'ThrottlerException: Too Many Requests' } }
        : { status, body: { errors: [{ type: 'CURRENT_PASSWORD_INVALID' }] } },
    );
    const wrong = await E.changePassword('nope', 'new-pass-456').catch((e) => e);
    expect(wrong.fieldErrors.currentPassword).toBe('Your current password isn’t right.');
    status = 429;
    const many = await E.changePassword('nope', 'new-pass-456').catch((e) => e);
    expect(many.status).toBe(429);
    expect(many.message).toMatch(/Wait a minute/);
  });

  it('reads the signed-in account', async () => {
    stubEngine(() => ({
      body: { id: 40, first_name: 'Robin', last_name: 'Ash', email: 'robin.ash@example.test' },
    }));
    expect(await E.currentUser()).toEqual({
      id: 40,
      firstName: 'Robin',
      lastName: 'Ash',
      email: 'robin.ash@example.test',
    });
  });
});

describe('mappers', () => {
  it('treats a missing is_invite_accepted as accepted when an accept date exists', () => {
    expect(mapTeamUser({ id: 1, email: 'a@example.test', inviteAcceptedAt: '2026-01-01' }).status).toBe(
      'active',
    );
    expect(mapTeamUser({ id: 1, email: 'a@example.test' }).status).toBe('invited');
  });

  it('reads a pending invitation whose link has run out as expired, never an accepted one', () => {
    const pendingUser = { id: 1, email: 'a@example.test', isInviteAccepted: false };
    expect(mapTeamUser({ ...pendingUser, isInviteExpired: true }).status).toBe('invite-expired');
    expect(mapTeamUser({ ...pendingUser, isInviteExpired: false }).status).toBe('invited');
    expect(
      mapTeamUser({ id: 1, email: 'a@example.test', isInviteAccepted: true, isInviteExpired: true }).status,
    ).toBe('active');
  });

  it('names subjects by their engine key and tidies translated ability labels', () => {
    expect(
      mapSchema([
        {
          subject: 'SaleInvoice',
          subjectLabel: 'Sale invoices',
          abilities: [{ key: 'View', label: 'View', default: true }],
          extraAbilities: [{ key: 'bad-debt', label: 'Due amount to bad debit' }],
        },
        {
          subject: 'Report',
          subjectLabel: 'All reports',
          abilities: [{ key: 'bs', label: 'Balance sheet.' }],
        },
      ]),
    ).toEqual([
      {
        subject: 'SaleInvoice',
        label: 'Invoices',
        abilities: [
          { key: 'View', label: 'View', default: true },
          { key: 'bad-debt', label: 'Write off bad debt', default: false },
        ],
      },
      {
        subject: 'Report',
        label: 'Reports',
        abilities: [{ key: 'bs', label: 'Balance sheet', default: false }],
      },
    ]);
  });

  it('humanises unknown schema labels', () => {
    expect(
      mapSchema([
        {
          subject: 'Thing',
          subjectLabel: 'ability.new_things',
          abilities: [{ key: 'X', label: 'ability.do_something_new' }],
        },
      ]),
    ).toEqual([
      {
        subject: 'Thing',
        label: 'New things',
        abilities: [{ key: 'X', label: 'Do something new', default: false }],
      },
    ]);
  });
});
