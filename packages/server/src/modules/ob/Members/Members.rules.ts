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
  // The engine's own not-found codes (Users.constants.ts, Roles/constants.ts).
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  ROLE_NOT_FOUND: 'ROLE_NOT_FOUND',
  ID_INVALID: 'MEMBERS_ID_INVALID',
  LAST_ADMIN: 'LAST_ADMIN_REQUIRED',
  CURRENT_PASSWORD_INVALID: 'CURRENT_PASSWORD_INVALID',
  PASSWORD_UNCHANGED: 'PASSWORD_UNCHANGED',
  COMPANY_UNKNOWN: 'MEMBERS_COMPANY_UNKNOWN',
  // The engine's own code (Users.constants.ts), now also checked here.
  CANNOT_CHANGE_OWN_ROLE: 'CANNOT_AUTHORIZED_USER_MUTATE_ROLE',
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
  USER_NOT_FOUND: 'The user was not found.',
  ROLE_NOT_FOUND: 'The role was not found.',
  MEMBERS_ID_INVALID: 'The id must be a whole number.',
  MEMBERS_COMPANY_UNKNOWN: 'The current company could not be found.',
  CANNOT_AUTHORIZED_USER_MUTATE_ROLE: 'You cannot change your own role.',
  LAST_ADMIN_REQUIRED:
    'The company needs at least one other active Admin before this Admin can be removed or demoted.',
};

/** The guarded operation, from the upstream controller and handler. */
export type MemberAction =
  | { kind: 'open' }
  | { kind: 'admin' }
  | { kind: 'user.edit'; targetId: number }
  | { kind: 'user.delete'; targetId: number }
  | { kind: 'user.inactivate'; targetId: number }
  | { kind: 'role.edit'; roleId: number };

/**
 * A route id as a positive integer, or NaN when it is anything else ('5abc',
 * '1e3', ' 5', ''). `Number()` would read '1e3' as 1000 and the engine's own
 * parsing could disagree with the guard, so the guard accepts digits only.
 */
export function parseRouteId(value: unknown): number {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^\d+$/.test(text)) return NaN;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : NaN;
}

const validId = (id: number) => Number.isSafeInteger(id) && id > 0;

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
  const id = parseRouteId(params?.id);
  if (controller === 'UsersController' && handler === 'editUser') {
    return { kind: 'user.edit', targetId: id };
  }
  if (controller === 'UsersController' && handler === 'deleteUser') {
    return { kind: 'user.delete', targetId: id };
  }
  if (controller === 'UsersController' && handler === 'inactivateUser') {
    return { kind: 'user.inactivate', targetId: id };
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
    /** The target's role is the built-in Admin role. */
    isAdmin?: boolean;
    /** Active Admins in the company other than the target. */
    otherActiveAdmins?: number;
  };
  /** The edit request: the role and email asked for. */
  edit?: { roleId?: number; email?: string; newRoleIsAdmin?: boolean };
  /** The role being edited is a built-in one. */
  rolePredefined?: boolean;
  /** The role named by a role.edit route exists. */
  roleFound?: boolean;
}

export interface MemberRefusal {
  code: string;
  message: string;
  status: HttpStatus;
}

export const refuse = (
  code: string,
  status: HttpStatus = HttpStatus.BAD_REQUEST,
): MemberRefusal => ({ code, message: MESSAGES[code] ?? code, status });

/**
 * Sign-up and the engine's user edit store the email exactly as sent (no
 * trimming or case folding), so only an identical string is "unchanged".
 */
const sameEmail = (a?: string, b?: string) =>
  String(a ?? '') === String(b ?? '');

/** Removing or demoting this Admin would leave no other active Admin. */
const lastAdmin = (facts: MemberFacts) =>
  !!facts.target?.isAdmin && (facts.target.otherActiveAdmins ?? 0) < 1;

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
  // A malformed id is refused before anything else, so the guard never
  // skips its target checks while the engine reads the id differently.
  if ('targetId' in action && !validId(action.targetId)) {
    return refuse(OB_MEMBERS_ERRORS.ID_INVALID);
  }
  if ('roleId' in action && !validId(action.roleId)) {
    return refuse(OB_MEMBERS_ERRORS.ID_INVALID);
  }
  switch (action.kind) {
    case 'open':
      return null;

    case 'user.edit': {
      const { target } = facts;
      // Anyone may save their own name, but not change their own role (the
      // engine checks this too) or, once accepted, their own email.
      if (target?.isSelf) {
        if (
          facts.edit?.roleId !== undefined &&
          Number(facts.edit.roleId) !== Number(target.roleId)
        ) {
          return refuse(OB_MEMBERS_ERRORS.CANNOT_CHANGE_OWN_ROLE);
        }
        return emailChanged(facts)
          ? refuse(OB_MEMBERS_ERRORS.EMAIL_READ_ONLY)
          : null;
      }
      if (!facts.actorIsAdmin) {
        return refuse(OB_MEMBERS_ERRORS.ADMIN_REQUIRED, HttpStatus.FORBIDDEN);
      }
      // Refuse rather than let the engine decide: the checks below need it.
      if (!target) {
        return refuse(OB_MEMBERS_ERRORS.USER_NOT_FOUND, HttpStatus.NOT_FOUND);
      }
      if (facts.edit?.roleId !== undefined && !validId(facts.edit.roleId)) {
        return refuse(OB_MEMBERS_ERRORS.ID_INVALID);
      }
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
      if (
        facts.edit?.roleId !== undefined &&
        Number(facts.edit.roleId) !== Number(target.roleId) &&
        !facts.edit.newRoleIsAdmin &&
        lastAdmin(facts)
      ) {
        return refuse(OB_MEMBERS_ERRORS.LAST_ADMIN);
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
      if (!target) {
        return refuse(OB_MEMBERS_ERRORS.USER_NOT_FOUND, HttpStatus.NOT_FOUND);
      }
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
      if (lastAdmin(facts)) {
        return refuse(OB_MEMBERS_ERRORS.LAST_ADMIN);
      }
      return null;
    }

    case 'user.inactivate': {
      // Owner-only and not-yourself stay with the engine (UserActivationGuard,
      // CANNOT_INACTIVATE_YOURSELF); this adds the Admin count.
      const { target } = facts;
      if (!facts.actorIsAdmin) {
        return refuse(OB_MEMBERS_ERRORS.ADMIN_REQUIRED, HttpStatus.FORBIDDEN);
      }
      if (!target) {
        return refuse(OB_MEMBERS_ERRORS.USER_NOT_FOUND, HttpStatus.NOT_FOUND);
      }
      if (lastAdmin(facts)) {
        return refuse(OB_MEMBERS_ERRORS.LAST_ADMIN);
      }
      return null;
    }

    case 'role.edit':
      if (!facts.actorIsAdmin) {
        return refuse(OB_MEMBERS_ERRORS.ADMIN_REQUIRED, HttpStatus.FORBIDDEN);
      }
      if (facts.roleFound === false) {
        return refuse(OB_MEMBERS_ERRORS.ROLE_NOT_FOUND, HttpStatus.NOT_FOUND);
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
