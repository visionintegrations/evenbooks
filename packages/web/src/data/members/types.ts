/**
 * Users, roles and the signed-in person's profile (M8 P5b, design/m8-p5-users-profile.md). Kept apart from
 * `data/types.ts` like the money seam, so parallel work on the shared data files doesn't conflict.
 */

export type TeamUserStatus = 'active' | 'invited' | 'invite-expired' | 'inactive';

/** The invitation was never accepted, whether or not its link still works. */
export const isInvitePending = (status: TeamUserStatus) =>
  status === 'invited' || status === 'invite-expired';

/** One member of this company (`GET /api/users` row). `id` is the company's user id, `systemUserId` the sign-in account's. */
export interface TeamUser {
  id: number;
  systemUserId: number | null;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  roleId: number | null;
  roleName: string;
  roleSlug: string;
  status: TeamUserStatus;
  isOwner: boolean;
  invitedAt: string | null;
}

export interface RolePermission {
  id: number | null;
  subject: string;
  ability: string;
  value: boolean;
}

export interface TeamRole {
  id: number;
  slug: string;
  name: string;
  description: string;
  /** Built-in (Admin, Staff, Accountant, Read-only): can’t be changed. */
  predefined: boolean;
  permissions: RolePermission[];
}

export interface PermissionAbility {
  key: string;
  label: string;
  default: boolean;
}

/** One row of the role editor's permission grid (`GET /api/roles/permissions/schema`). */
export interface PermissionSubject {
  subject: string;
  label: string;
  abilities: PermissionAbility[];
}

export interface InviteInput {
  email: string;
  roleId: number;
}

export interface EditUserInput {
  firstName: string;
  lastName: string;
  email: string;
  roleId: number;
}

export interface RoleInput {
  name: string;
  description: string;
  permissions: { subject: string; ability: string; value: boolean; permissionId?: number }[];
}

/** The signed-in person (`GET /api/auth/account`). `id` is the system user id. */
export interface CurrentUser {
  id: number | null;
  firstName: string;
  lastName: string;
  email: string;
}

export interface ChangePasswordResult {
  /** The new session token issued after every older one was revoked; absent if the engine sent none. */
  token: string | null;
  /** True when two-step is on: there is no new token, and the person signs in again. */
  signInRequired: boolean;
}
