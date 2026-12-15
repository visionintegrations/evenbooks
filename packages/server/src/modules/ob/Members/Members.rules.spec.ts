import { HttpStatus } from '@nestjs/common';
import {
  decideMemberAction,
  MemberFacts,
  memberActionFor,
  parseRouteId,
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
          edit: { roleId: 2, email: 'member@example.com' },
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

  describe('malformed and missing ids (review fix A)', () => {
    it('parses route ids as digits only', () => {
      expect(parseRouteId('5')).toBe(5);
      expect(parseRouteId(7)).toBe(7);
      for (const bad of [
        '5abc',
        '1e3',
        ' 5',
        '-1',
        '0',
        '',
        '5.0',
        undefined,
      ]) {
        expect(parseRouteId(bad)).toBeNaN();
      }
      expect(
        memberActionFor('UsersController', 'deleteUser', 'DELETE', {
          id: '5abc',
        }),
      ).toEqual({ kind: 'user.delete', targetId: NaN });
    });

    it('refuses a malformed id with 400 before any other check', () => {
      for (const kind of ['user.edit', 'user.delete', 'user.inactivate']) {
        const refusal = decideMemberAction({ kind, targetId: NaN } as any, {
          ...owner,
        });
        expect(refusal?.code).toBe('MEMBERS_ID_INVALID');
        expect(refusal?.status).toBe(HttpStatus.BAD_REQUEST);
      }
      expect(codeOf({ kind: 'role.edit', roleId: NaN }, { ...staff })).toBe(
        'MEMBERS_ID_INVALID',
      );
    });

    it('refuses a missing target with 404 instead of falling through', () => {
      for (const kind of ['user.edit', 'user.delete', 'user.inactivate']) {
        const refusal = decideMemberAction({ kind, targetId: 999 } as any, {
          ...admin,
        });
        expect(refusal?.code).toBe('USER_NOT_FOUND');
        expect(refusal?.status).toBe(HttpStatus.NOT_FOUND);
      }
      const role = decideMemberAction(
        { kind: 'role.edit', roleId: 999 },
        { ...admin, roleFound: false },
      );
      expect(role?.code).toBe('ROLE_NOT_FOUND');
      expect(role?.status).toBe(HttpStatus.NOT_FOUND);
    });

    it('still answers 403 (not 404) to a non-admin for a missing target', () => {
      expect(codeOf({ kind: 'user.delete', targetId: 999 }, { ...staff })).toBe(
        'MEMBERS_ADMIN_REQUIRED',
      );
      expect(codeOf({ kind: 'user.edit', targetId: 999 }, { ...staff })).toBe(
        'MEMBERS_ADMIN_REQUIRED',
      );
    });

    it('refuses a malformed role id in the edit body', () => {
      expect(
        codeOf(
          { kind: 'user.edit', targetId: 1 },
          { ...admin, target: target(), edit: { roleId: NaN } },
        ),
      ).toBe('MEMBERS_ID_INVALID');
    });
  });

  describe('last active Admin (review fix C)', () => {
    const lastAdmin = target({
      isAdmin: true,
      otherActiveAdmins: 0,
      roleId: 1,
    });
    const oneOfTwo = target({ isAdmin: true, otherActiveAdmins: 1, roleId: 1 });

    it('refuses demoting the last active Admin', () => {
      const edit = { kind: 'user.edit' as const, targetId: 1 };
      expect(
        codeOf(edit, {
          ...owner,
          target: lastAdmin,
          edit: { roleId: 2, newRoleIsAdmin: false },
        }),
      ).toBe('LAST_ADMIN_REQUIRED');
      expect(
        codeOf(edit, {
          ...owner,
          target: oneOfTwo,
          edit: { roleId: 2, newRoleIsAdmin: false },
        }),
      ).toBeNull();
      // Saving the same role (e.g. a name change) is not a demotion.
      expect(
        codeOf(edit, { ...owner, target: lastAdmin, edit: { roleId: 1 } }),
      ).toBeNull();
    });

    it('refuses deleting or deactivating the last active Admin', () => {
      for (const kind of ['user.delete', 'user.inactivate'] as const) {
        expect(
          codeOf({ kind, targetId: 1 }, { ...owner, target: lastAdmin }),
        ).toBe('LAST_ADMIN_REQUIRED');
        expect(
          codeOf({ kind, targetId: 1 }, { ...owner, target: oneOfTwo }),
        ).toBeNull();
      }
    });

    it('ignores the count for non-Admin targets', () => {
      expect(
        codeOf(
          { kind: 'user.delete', targetId: 1 },
          {
            ...admin,
            target: target({ isAdmin: false, otherActiveAdmins: 0 }),
          },
        ),
      ).toBeNull();
    });

    it('maps inactivateUser to its own rule', () => {
      expect(
        memberActionFor('UsersController', 'inactivateUser', 'PUT', {
          id: '3',
        }),
      ).toEqual({ kind: 'user.inactivate', targetId: 3 });
    });
  });

  describe('follow-ups (P5)', () => {
    const edit = { kind: 'user.edit' as const, targetId: 1 };

    it('compares an accepted user email exactly, as sign-up stores it', () => {
      for (const email of ['MEMBER@example.com', ' member@example.com']) {
        expect(
          codeOf(edit, {
            ...owner,
            target: target(),
            edit: { roleId: 2, email },
          }),
        ).toBe('EMAIL_READ_ONLY');
        expect(
          codeOf(edit, {
            ...staff,
            target: target({ isSelf: true }),
            edit: { roleId: 2, email },
          }),
        ).toBe('EMAIL_READ_ONLY');
      }
      expect(
        codeOf(edit, {
          ...owner,
          target: target(),
          edit: { roleId: 2, email: 'member@example.com' },
        }),
      ).toBeNull();
    });

    it('refuses changing your own role, for admins and staff alike', () => {
      for (const actor of [staff, admin, owner]) {
        const refusal = decideMemberAction(edit, {
          ...actor,
          target: target({ isSelf: true, roleId: 2 }),
          edit: { roleId: 1, email: 'member@example.com' },
        });
        expect(refusal?.code).toBe('CANNOT_AUTHORIZED_USER_MUTATE_ROLE');
        expect(refusal?.status).toBe(HttpStatus.BAD_REQUEST);
      }
    });

    it('lets you save your own row with the same role', () => {
      expect(
        codeOf(edit, {
          ...admin,
          target: target({ isSelf: true, roleId: 2 }),
          edit: { roleId: 2, email: 'member@example.com' },
        }),
      ).toBeNull();
    });
  });
});
