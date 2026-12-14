import { HttpStatus } from '@nestjs/common';
import type { UserTenantRole } from '@/modules/System/models/UserTenant.model';
import { outranks } from '../common/member-rank';

/**
 * Evenbooks M8 P5a: who may manage the company's members and roles.
 * See docs/evenbooks/design/m8-p5-users-profile.md (E1, E3, E4).
 */
export const OB_MEMBERS_ERRORS = {
  ADMIN_REQUIRED: 'MEMBERS_ADMIN_REQUIRED',
  CANNOT_DELETE_SELF: 'CANNOT_DELETE_SELF',
  MEMBER_OUTRANKS_YOU: 'MEMBER_OUTRANKS_YOU',
  OWNER_CANNOT_BE_REMOVED: 'OWNER_CANNOT_BE_REMOVED',
  OWNER_MUST_STAY_ADMIN: 'OWNER_MUST_STAY_ADMIN',
  EMAIL_READ_ONLY: 'EMAIL_READ_ONLY',
  // The engine's own code (Roles/constants.ts), reused for edits.
  ROLE_PREFINED: 'ROLE_PREFINED',
  CURRENT_PASSWORD_INVALID: 'CURRENT_PASSWORD_INVALID',
  PASSWORD_UNCHANGED: 'PASSWORD_UNCHANGED',
} as const;

const MESSAGES: Record<string, string> = {
  MEMBERS_ADMIN_REQUIRED: 'Only an administrator can manage users and roles.',
  CANNOT_DELETE_SELF: 'You cannot delete yourself.',
  MEMBER_OUTRANKS_YOU: 'You cannot change the company owner.',
  OWNER_CANNOT_BE_REMOVED: 'The company owner cannot be deleted.',
  OWNER_MUST_STAY_ADMIN: 'The company owner is always an Admin.',
  EMAIL_READ_ONLY:
    'The email of a user who accepted the invitation cannot be changed.',
  ROLE_PREFINED: "Built-in roles can't be changed.",
};

/** The guarded operation, from the upstream controller and handler. */
export type MemberAction =
  | { kind: 'open' }
  | { kind: 'admin' }
  | { kind: 'user.edit'; targetId: number }
  | { kind: 'user.delete'; targetId: number }
  | { kind: 'role.edit'; roleId: number };

/**
 * Maps an upstream route to the rule that guards it. Reads stay open; any
 * other mutation of these controllers, including one added upstream later,
 * needs an administrator.
 */
export function memberActionFor(
  controller: string,
  handler: string,
  method: string,
  params: Record<string, string | undefined>,
): MemberAction {
  if (String(method).toUpperCase() === 'GET') {
    return { kind: 'open' };
  }
  const id = Number(params?.id);
  if (controller === 'UsersController' && handler === 'editUser') {
    return { kind: 'user.edit', targetId: id };
  }
  if (controller === 'UsersController' && handler === 'deleteUser') {
    return { kind: 'user.delete', targetId: id };
  }
  if (controller === 'RolesController' && handler === 'editRole') {
    return { kind: 'role.edit', roleId: id };
  }
  return { kind: 'admin' };
}

export interface MemberFacts {
  actorIsAdmin: boolean;
  actorRole?: UserTenantRole;
  /** The tenant user acted on, when the route names one and it exists. */
  target?: {
    isSelf: boolean;
    companyRole?: UserTenantRole;
    inviteAccepted: boolean;
    roleId: number;
    email: string;
  };
  /** The edit request: the role and email asked for. */
  edit?: { roleId?: number; email?: string; newRoleIsAdmin?: boolean };
  /** The role being edited is a built-in one. */
  rolePredefined?: boolean;
}

export interface MemberRefusal {
  code: string;
  message: string;
  status: HttpStatus;
}

const refuse = (
  code: string,
  status: HttpStatus = HttpStatus.BAD_REQUEST,
): MemberRefusal => ({ code, message: MESSAGES[code] ?? code, status });

const sameEmail = (a?: string, b?: string) =>
  String(a ?? '')
    .trim()
    .toLowerCase() ===
  String(b ?? '')
    .trim()
    .toLowerCase();

const emailChanged = (facts: MemberFacts) =>
  !!facts.target?.inviteAccepted &&
  facts.edit?.email !== undefined &&
  !sameEmail(facts.edit.email, facts.target.email);

/**
 * The refusal for an action, or null when it may go ahead. Pure, for unit
 * tests; the guard gathers the facts.
 */
export function decideMemberAction(
  action: MemberAction,
  facts: MemberFacts,
): MemberRefusal | null {
  switch (action.kind) {
    case 'open':
      return null;

    case 'user.edit': {
      const { target } = facts;
      // Anyone may save their own name. Their own role change is refused by
      // the engine (CANNOT_AUTHORIZED_USER_MUTATE_ROLE).
      if (target?.isSelf) {
        return emailChanged(facts)
          ? refuse(OB_MEMBERS_ERRORS.EMAIL_READ_ONLY)
          : null;
      }
      if (!facts.actorIsAdmin) {
        return refuse(OB_MEMBERS_ERRORS.ADMIN_REQUIRED, HttpStatus.FORBIDDEN);
      }
      if (!target) return null;
      if (outranks(target.companyRole, facts.actorRole)) {
        return refuse(
          OB_MEMBERS_ERRORS.MEMBER_OUTRANKS_YOU,
          HttpStatus.FORBIDDEN,
        );
      }
      if (
        target.companyRole === 'owner' &&
        facts.edit?.roleId !== undefined &&
        Number(facts.edit.roleId) !== Number(target.roleId) &&
        !facts.edit.newRoleIsAdmin
      ) {
        return refuse(OB_MEMBERS_ERRORS.OWNER_MUST_STAY_ADMIN);
      }
      if (emailChanged(facts)) {
        return refuse(OB_MEMBERS_ERRORS.EMAIL_READ_ONLY);
      }
      return null;
    }

    case 'user.delete': {
      const { target } = facts;
      if (!facts.actorIsAdmin) {
        return refuse(OB_MEMBERS_ERRORS.ADMIN_REQUIRED, HttpStatus.FORBIDDEN);
      }
      if (!target) return null;
      if (target.isSelf) {
        return refuse(OB_MEMBERS_ERRORS.CANNOT_DELETE_SELF);
      }
      if (outranks(target.companyRole, facts.actorRole)) {
        return refuse(
          OB_MEMBERS_ERRORS.MEMBER_OUTRANKS_YOU,
          HttpStatus.FORBIDDEN,
        );
      }
      if (target.companyRole === 'owner') {
        return refuse(OB_MEMBERS_ERRORS.OWNER_CANNOT_BE_REMOVED);
      }
      return null;
    }

    case 'role.edit':
      if (!facts.actorIsAdmin) {
        return refuse(OB_MEMBERS_ERRORS.ADMIN_REQUIRED, HttpStatus.FORBIDDEN);
      }
      return facts.rolePredefined
        ? refuse(OB_MEMBERS_ERRORS.ROLE_PREFINED)
        : null;

    case 'admin':
    default:
      return facts.actorIsAdmin
        ? null
        : refuse(OB_MEMBERS_ERRORS.ADMIN_REQUIRED, HttpStatus.FORBIDDEN);
  }
}
