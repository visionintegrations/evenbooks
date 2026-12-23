/**
 * Which actions each Manage users row offers (design/m8-p5-users-profile.md "Users tab", "P5b: permissions" and
 * "Edge cases"). Pure: the page renders what this returns. It mirrors the engine's rules so people aren't offered
 * what will be refused, but the engine stays the authority and still checks every request.
 */
import type { Can } from '@/lib/permissions';
import { isInvitePending, type TeamRole, type TeamUser } from '@/data/members/types';

export const ADMIN_ONLY = 'Only an admin can add or change users.';
export const OWNER_ONLY_ACTIVATION = 'Only the company owner can make users active or inactive.';
export const OWNER_PROTECTED = 'Only the company owner can change the owner’s user.';
export const ROLE_IN_USE = 'Move its users to another role first';

export interface Viewer {
  /** The role is still loading: show every action, disabled. */
  loading: boolean;
  /** `manage all` (the Admin role); true when the role couldn't be read, so the engine decides. */
  isAdmin: boolean;
  /** The signed-in person owns the company. */
  isOwner: boolean;
  /** The signed-in person's system user id, when known. */
  systemUserId: number | null;
}

export function viewerFrom(
  can: Can,
  roleLoading: boolean,
  users: TeamUser[] | undefined,
  systemUserId: number | null,
): Viewer {
  const own = systemUserId === null ? undefined : users?.find((u) => u.systemUserId === systemUserId);
  return {
    loading: roleLoading || users === undefined,
    isAdmin: !roleLoading && can('all', 'manage'),
    isOwner: Boolean(own?.isOwner),
    systemUserId,
  };
}

export type MenuKind = 'inactivate' | 'activate' | 'delete' | 'resend' | 'cancel';

export interface Action<K extends string = string> {
  kind: K;
  enabled: boolean;
  /** Why it is disabled (tooltip). */
  reason?: string;
}

export interface RowActions {
  /** The row is the signed-in person. */
  self: boolean;
  /** Edit opens the dialog, goes to My profile (yourself), or is absent (pending invite). */
  edit: (Action<'dialog' | 'profile'> & { roleLocked: boolean }) | null;
  menu: Action<MenuKind>[];
}

const admin = (v: Viewer, reason = ADMIN_ONLY) =>
  v.loading ? { enabled: false } : v.isAdmin ? { enabled: true } : { enabled: false, reason };

export function rowActions(row: TeamUser, v: Viewer): RowActions {
  const self = v.systemUserId !== null && row.systemUserId === v.systemUserId;
  if (self) {
    return { self, edit: { kind: 'profile', enabled: !v.loading, roleLocked: true }, menu: [] };
  }
  if (isInvitePending(row.status)) {
    return {
      self,
      edit: null,
      menu: [
        { kind: 'resend', ...admin(v) },
        { kind: 'cancel', ...admin(v) },
      ],
    };
  }
  if (row.isOwner) {
    // A non-owner admin can't edit the owner at all; the owner's own row is `self` above.
    const edit = v.loading
      ? { enabled: false }
      : { enabled: false, reason: v.isAdmin ? OWNER_PROTECTED : ADMIN_ONLY };
    return { self, edit: { kind: 'dialog', roleLocked: true, ...edit }, menu: [] };
  }
  const activation: Action<MenuKind> = {
    kind: row.status === 'inactive' ? 'activate' : 'inactivate',
    ...(v.loading
      ? { enabled: false }
      : v.isOwner
        ? { enabled: true }
        : { enabled: false, reason: v.isAdmin ? OWNER_ONLY_ACTIVATION : ADMIN_ONLY }),
  };
  return {
    self,
    edit: { kind: 'dialog', roleLocked: false, ...admin(v) },
    menu: [activation, { kind: 'delete', ...admin(v) }],
  };
}

export const MENU_LABELS: Record<MenuKind, string> = {
  inactivate: 'Make inactive',
  activate: 'Make active',
  delete: 'Delete user',
  resend: 'Resend invitation',
  cancel: 'Cancel invitation',
};

export const STATUS_LABELS: Record<TeamUser['status'], string> = {
  active: 'Active',
  invited: 'Invited',
  'invite-expired': 'Invitation expired',
  inactive: 'Inactive',
};

/** The Add user button and New role: admins only. */
export const canManage = (v: Viewer): Action<'manage'> => ({ kind: 'manage', ...admin(v) });

export interface RoleRowActions {
  /** Built-in roles open read-only (View); custom ones open the editor (Edit). */
  open: 'view' | 'edit';
  delete: Action<'delete'> | null;
}

export function roleActions(role: TeamRole, userCount: number, v: Viewer): RoleRowActions {
  if (role.predefined) return { open: 'view', delete: null };
  const base = admin(v);
  const del: Action<'delete'> =
    base.enabled && userCount > 0
      ? { kind: 'delete', enabled: false, reason: ROLE_IN_USE }
      : { kind: 'delete', ...base };
  return { open: v.isAdmin || v.loading ? 'edit' : 'view', delete: del };
}

/** Users per role id, from the users list (pending invites count too: they hold the role). */
export function roleUserCounts(users: TeamUser[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const u of users) if (u.roleId !== null) counts.set(u.roleId, (counts.get(u.roleId) ?? 0) + 1);
  return counts;
}

const ROLE_SUMMARIES: Record<string, string> = {
  accountant:
    'Can do everything in the books, including the closing date, but can’t change company details or users.',
  'read-only': 'Can look at everything, but can’t change anything.',
};

/** What a role allows, in one sentence: ours for the roles defined in code, else the role’s description. */
export const roleDescription = (role: Pick<TeamRole, 'slug' | 'description'>) =>
  (role.slug === 'admin' ? 'Full access to everything' : ROLE_SUMMARIES[role.slug]) ?? role.description;

/** Name column text: pending invites have no name yet, so they show the email. */
export const displayName = (u: TeamUser) => u.fullName || u.email;
