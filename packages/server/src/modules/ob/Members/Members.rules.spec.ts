import { HttpStatus } from '@nestjs/common';
import {
  decideMemberAction,
  MemberFacts,
  memberActionFor,
} from './Members.rules';

const target = (over: Partial<MemberFacts['target']> = {}) => ({
  isSelf: false,
  companyRole: 'member' as const,
  inviteAccepted: true,
  roleId: 2,
  email: 'member@example.com',
  ...over,
});

const admin = { actorIsAdmin: true, actorRole: 'member' as const };
const owner = { actorIsAdmin: true, actorRole: 'owner' as const };
const staff = { actorIsAdmin: false, actorRole: 'member' as const };

const codeOf = (action: any, facts: MemberFacts) =>
  decideMemberAction(action, facts)?.code ?? null;

describe('memberActionFor', () => {
  it('leaves reads open', () => {
    expect(memberActionFor('UsersController', 'listUsers', 'GET', {})).toEqual({
      kind: 'open',
    });
    expect(memberActionFor('RolesController', 'getRole', 'get', {})).toEqual({
      kind: 'open',
    });
  });

  it('names the edit, delete and role-edit rules', () => {
    expect(
      memberActionFor('UsersController', 'editUser', 'PUT', { id: '4' }),
    ).toEqual({ kind: 'user.edit', targetId: 4 });
    expect(
      memberActionFor('UsersController', 'deleteUser', 'DELETE', { id: '5' }),
    ).toEqual({ kind: 'user.delete', targetId: 5 });
    expect(
      memberActionFor('RolesController', 'editRole', 'PUT', { id: '6' }),
    ).toEqual({ kind: 'role.edit', roleId: 6 });
  });

  it('needs an admin for every other mutation, unknown ones included', () => {
    for (const [c, h, m] of [
      ['UsersInviteController', 'sendInvite', 'PATCH'],
      ['UsersInviteController', 'sendBulkInvites', 'POST'],
      ['UsersInviteController', 'resendInvite', 'POST'],
      ['RolesController', 'createRole', 'POST'],
      ['RolesController', 'deleteRole', 'DELETE'],
      ['UsersController', 'activateUser', 'PUT'],
      ['UsersController', 'somethingNew', 'POST'],
    ]) {
      expect(memberActionFor(c, h, m, { id: '1' })).toEqual({ kind: 'admin' });
    }
  });
});

describe('decideMemberAction', () => {
  it('admin-only actions refuse non-admins with 403', () => {
    const refusal = decideMemberAction({ kind: 'admin' }, staff);
    expect(refusal?.code).toBe('MEMBERS_ADMIN_REQUIRED');
    expect(refusal?.status).toBe(HttpStatus.FORBIDDEN);
    expect(decideMemberAction({ kind: 'admin' }, admin)).toBeNull();
  });

  describe('user.edit', () => {
    const edit = { kind: 'user.edit' as const, targetId: 1 };

    it('lets anyone save their own name', () => {
      expect(
        codeOf(edit, {
          ...staff,
          target: target({ isSelf: true }),
          edit: { roleId: 2, email: 'MEMBER@example.com ' },
        }),
      ).toBeNull();
    });

    it('refuses your own email change', () => {
      expect(
        codeOf(edit, {
          ...staff,
          target: target({ isSelf: true }),
          edit: { roleId: 2, email: 'new@example.com' },
        }),
      ).toBe('EMAIL_READ_ONLY');
    });

    it('refuses a non-admin editing someone else', () => {
      expect(
        codeOf(edit, { ...staff, target: target(), edit: { roleId: 2 } }),
      ).toBe('MEMBERS_ADMIN_REQUIRED');
    });

    it('refuses a non-owner admin editing the owner', () => {
      const refusal = decideMemberAction(edit, {
        ...admin,
        target: target({ companyRole: 'owner', roleId: 1 }),
        edit: { roleId: 1, email: 'member@example.com' },
      });
      expect(refusal?.code).toBe('MEMBER_OUTRANKS_YOU');
      expect(refusal?.status).toBe(HttpStatus.FORBIDDEN);
    });

    it('keeps an owner an Admin', () => {
      expect(
        codeOf(edit, {
          ...owner,
          target: target({ companyRole: 'owner', roleId: 1 }),
          edit: { roleId: 2, newRoleIsAdmin: false },
        }),
      ).toBe('OWNER_MUST_STAY_ADMIN');
    });

    it("refuses an accepted user's email change, allows a pending one", () => {
      expect(
        codeOf(edit, {
          ...owner,
          target: target(),
          edit: { roleId: 2, email: 'new@example.com' },
        }),
      ).toBe('EMAIL_READ_ONLY');
      expect(
        codeOf(edit, {
          ...owner,
          target: target({ inviteAccepted: false }),
          edit: { roleId: 2, email: 'new@example.com' },
        }),
      ).toBeNull();
    });

    it('lets an admin change a member role', () => {
      expect(
        codeOf(edit, {
          ...admin,
          target: target(),
          edit: { roleId: 1, email: 'member@example.com' },
        }),
      ).toBeNull();
    });
  });

  describe('user.delete', () => {
    const del = { kind: 'user.delete' as const, targetId: 1 };

    it('refuses non-admins, yourself, and the owner', () => {
      expect(codeOf(del, { ...staff, target: target() })).toBe(
        'MEMBERS_ADMIN_REQUIRED',
      );
      expect(codeOf(del, { ...owner, target: target({ isSelf: true }) })).toBe(
        'CANNOT_DELETE_SELF',
      );
      expect(
        codeOf(del, { ...admin, target: target({ companyRole: 'owner' }) }),
      ).toBe('MEMBER_OUTRANKS_YOU');
      expect(
        codeOf(del, { ...owner, target: target({ companyRole: 'owner' }) }),
      ).toBe('OWNER_CANNOT_BE_REMOVED');
    });

    it('lets an admin delete a member', () => {
      expect(codeOf(del, { ...admin, target: target() })).toBeNull();
    });
  });

  describe('role.edit', () => {
    const edit = { kind: 'role.edit' as const, roleId: 1 };

    it('refuses built-in roles, and non-admins', () => {
      expect(codeOf(edit, { ...owner, rolePredefined: true })).toBe(
        'ROLE_PREFINED',
      );
      expect(codeOf(edit, { ...staff, rolePredefined: false })).toBe(
        'MEMBERS_ADMIN_REQUIRED',
      );
      expect(codeOf(edit, { ...admin, rolePredefined: false })).toBeNull();
    });
  });
});
