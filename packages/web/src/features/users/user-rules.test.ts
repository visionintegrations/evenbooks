import { describe, expect, it } from 'vitest';
import type { TeamRole, TeamUser } from '@/data/members/types';
import { canWith } from '@/lib/permissions';
import {
  ADMIN_ONLY,
  OWNER_ONLY_ACTIVATION,
  OWNER_PROTECTED,
  ROLE_IN_USE,
  STATUS_LABELS,
  canManage,
  roleActions,
  roleUserCounts,
  rowActions,
  viewerFrom,
  type Viewer,
} from './user-rules';

const u = (id: number, over: Partial<TeamUser> = {}): TeamUser => ({
  id,
  systemUserId: id * 10,
  firstName: 'Pat',
  lastName: `Member${id}`,
  fullName: `Pat Member${id}`,
  email: `pat${id}@example.test`,
  roleId: 2,
  roleName: 'Staff',
  roleSlug: 'staff',
  status: 'active',
  isOwner: false,
  invitedAt: null,
  ...over,
});

const owner = u(1, { isOwner: true, roleId: 1, roleSlug: 'admin' });
const admin2 = u(2, { roleId: 1, roleSlug: 'admin' });
const active = u(3);
const inactive = u(4, { status: 'inactive' });
const pending = u(5, { status: 'invited', systemUserId: null, fullName: '' });
const users = [owner, admin2, active, inactive, pending];

const ownerViewer: Viewer = { loading: false, isAdmin: true, isOwner: true, systemUserId: 10 };
const adminViewer: Viewer = { loading: false, isAdmin: true, isOwner: false, systemUserId: 20 };
const staffViewer: Viewer = { loading: false, isAdmin: false, isOwner: false, systemUserId: 40 };
const loadingViewer: Viewer = { loading: true, isAdmin: false, isOwner: false, systemUserId: null };

const menu = (row: TeamUser, v: Viewer) =>
  rowActions(row, v).menu.map(
    (a) => `${a.kind}:${a.enabled ? 'on' : 'off'}${a.reason ? `(${a.reason})` : ''}`,
  );

describe('viewerFrom', () => {
  it('reads admin from manage all and owner from the users list', () => {
    const admin = canWith([{ subject: 'all', action: 'manage' }]);
    expect(viewerFrom(admin, false, users, 10)).toEqual(ownerViewer);
    expect(viewerFrom(admin, false, users, 20)).toEqual(adminViewer);
    const staff = canWith([{ subject: 'SaleInvoice', action: 'View' }]);
    expect(viewerFrom(staff, false, users, 30).isAdmin).toBe(false);
  });

  it('is loading while the role or the users list loads', () => {
    const all = canWith(null);
    expect(viewerFrom(all, true, users, 10).loading).toBe(true);
    expect(viewerFrom(all, false, undefined, 10).loading).toBe(true);
  });

  it('allows when the role is unreadable (the engine decides)', () => {
    expect(viewerFrom(canWith(null), false, users, 30).isAdmin).toBe(true);
  });
});

describe('rowActions', () => {
  it('yourself: Edit goes to My profile, no menu', () => {
    for (const v of [ownerViewer, adminViewer, staffViewer]) {
      const me = users.find((x) => x.systemUserId === v.systemUserId)!;
      const r = rowActions(me, v);
      expect(r.self).toBe(true);
      expect(r.edit).toMatchObject({ kind: 'profile', enabled: true });
      expect(r.menu).toEqual([]);
    }
  });

  it('active member: owner may make inactive, admins may edit and delete', () => {
    expect(rowActions(active, ownerViewer).edit).toMatchObject({
      kind: 'dialog',
      enabled: true,
      roleLocked: false,
    });
    expect(menu(active, ownerViewer)).toEqual(['inactivate:on', 'delete:on']);
    expect(menu(active, adminViewer)).toEqual([`inactivate:off(${OWNER_ONLY_ACTIVATION})`, 'delete:on']);
  });

  it('inactive member offers Make active', () => {
    expect(menu(inactive, ownerViewer)).toEqual(['activate:on', 'delete:on']);
  });

  it('pending invite: no Edit, resend and cancel', () => {
    expect(rowActions(pending, adminViewer).edit).toBeNull();
    expect(menu(pending, adminViewer)).toEqual(['resend:on', 'cancel:on']);
  });

  it('expired invite: same actions as a pending one', () => {
    const expired = u(6, { status: 'invite-expired', systemUserId: null, fullName: '' });
    expect(rowActions(expired, adminViewer).edit).toBeNull();
    expect(menu(expired, adminViewer)).toEqual(['resend:on', 'cancel:on']);
    expect(STATUS_LABELS['invite-expired']).toBe('Invitation expired');
  });

  it('owner row: never deleted or deactivated; a non-owner admin cannot edit it, role locked', () => {
    const r = rowActions(owner, adminViewer);
    expect(r.menu).toEqual([]);
    expect(r.edit).toMatchObject({ enabled: false, roleLocked: true, reason: OWNER_PROTECTED });
  });

  it('staff: every action disabled with the admin-only reason', () => {
    expect(rowActions(active, staffViewer).edit).toMatchObject({ enabled: false, reason: ADMIN_ONLY });
    expect(menu(active, staffViewer)).toEqual([`inactivate:off(${ADMIN_ONLY})`, `delete:off(${ADMIN_ONLY})`]);
    expect(menu(pending, staffViewer)).toEqual([`resend:off(${ADMIN_ONLY})`, `cancel:off(${ADMIN_ONLY})`]);
    expect(canManage(staffViewer)).toMatchObject({ enabled: false, reason: ADMIN_ONLY });
  });

  it('loading: actions shown disabled without a reason', () => {
    expect(rowActions(active, loadingViewer).edit).toMatchObject({ enabled: false });
    expect(menu(active, loadingViewer)).toEqual(['inactivate:off', 'delete:off']);
    expect(canManage(loadingViewer).enabled).toBe(false);
  });
});

describe('roleActions', () => {
  const role = (id: number, predefined: boolean): TeamRole => ({
    id,
    slug: predefined ? 'staff' : 'custom',
    name: 'R',
    description: '',
    predefined,
    permissions: [],
  });

  it('built-in roles open read-only and cannot be deleted', () => {
    expect(roleActions(role(2, true), 0, adminViewer)).toEqual({ open: 'view', delete: null });
  });

  it('custom roles: edit and delete for admins, delete disabled while in use', () => {
    expect(roleActions(role(3, false), 0, adminViewer)).toEqual({
      open: 'edit',
      delete: { kind: 'delete', enabled: true },
    });
    expect(roleActions(role(3, false), 2, adminViewer).delete).toEqual({
      kind: 'delete',
      enabled: false,
      reason: ROLE_IN_USE,
    });
    expect(roleActions(role(3, false), 0, staffViewer)).toEqual({
      open: 'view',
      delete: { kind: 'delete', enabled: false, reason: ADMIN_ONLY },
    });
  });

  it('counts users per role, pending invites included', () => {
    expect(roleUserCounts(users)).toEqual(
      new Map([
        [1, 2],
        [2, 3],
      ]),
    );
  });
});
