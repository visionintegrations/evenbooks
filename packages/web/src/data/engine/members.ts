/**
 * Engine calls for users, roles and the profile (M8 P5b, design/m8-p5-users-profile.md "Engine endpoints"):
 * `/api/users`, `/api/invite`, `/api/roles`, `/api/auth/account` and Evenbooks' `POST /api/ob/auth/password`.
 * Requests are sent camelCase; responses arrive snake_case and are camelised by `request()`.
 */
import { ApiError } from '@/lib/api/errors';
import type { MembersSource } from '../members/source';
import { abilityLabel, subjectLabel } from '../members/labels';
import type { PermissionSubject, RoleInput, TeamRole, TeamUser, TeamUserStatus } from '../members/types';
import { request } from './http';

export interface RawTeamUser {
  id: number;
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  email: string;
  active?: boolean | number | null;
  systemUserId?: number | null;
  roleId?: number | null;
  roleName?: string | null;
  roleSlug?: string | null;
  invitedAt?: string | null;
  inviteAcceptedAt?: string | null;
  isInviteAccepted?: boolean | null;
  isInviteExpired?: boolean | null;
  isOwner?: boolean | null;
}

export function userStatus(
  r: Pick<RawTeamUser, 'active' | 'isInviteAccepted' | 'inviteAcceptedAt' | 'isInviteExpired'>,
): TeamUserStatus {
  const accepted = r.isInviteAccepted ?? Boolean(r.inviteAcceptedAt);
  if (!accepted) return r.isInviteExpired ? 'invite-expired' : 'invited';
  return r.active === false || r.active === 0 ? 'inactive' : 'active';
}

export function mapTeamUser(r: RawTeamUser): TeamUser {
  const firstName = r.firstName ?? '';
  const lastName = r.lastName ?? '';
  const fullName = (r.fullName ?? `${firstName} ${lastName}`).trim();
  return {
    id: Number(r.id),
    systemUserId: r.systemUserId === null || r.systemUserId === undefined ? null : Number(r.systemUserId),
    firstName,
    lastName,
    fullName,
    email: r.email ?? '',
    roleId: r.roleId === null || r.roleId === undefined ? null : Number(r.roleId),
    roleName: r.roleName ?? '',
    roleSlug: r.roleSlug ?? '',
    status: userStatus(r),
    isOwner: Boolean(r.isOwner),
    invitedAt: r.invitedAt ?? null,
  };
}

export interface RawRole {
  id: number;
  slug?: string | null;
  name: string;
  description?: string | null;
  predefined?: boolean | number | null;
  permissions?: { id?: number | null; subject: string; ability: string; value: boolean | number }[] | null;
}

export function mapRole(r: RawRole): TeamRole {
  return {
    id: Number(r.id),
    slug: r.slug ?? '',
    name: r.name,
    description: r.description ?? '',
    predefined: Boolean(r.predefined),
    permissions: (r.permissions ?? []).map((p) => ({
      id: p.id === null || p.id === undefined ? null : Number(p.id),
      subject: p.subject,
      ability: p.ability,
      value: Boolean(p.value),
    })),
  };
}

interface RawAbility {
  key: string;
  label?: string | null;
  default?: boolean | null;
}
export interface RawSubject {
  subject: string;
  subjectLabel?: string | null;
  abilities?: RawAbility[] | null;
  extraAbilities?: RawAbility[] | null;
}

export function mapSchema(raw: RawSubject[]): PermissionSubject[] {
  return raw.map((s) => ({
    subject: s.subject,
    label: subjectLabel(s.subject, s.subjectLabel),
    abilities: [...(s.abilities ?? []), ...(s.extraAbilities ?? [])].map((a) => ({
      key: a.key,
      label: abilityLabel(a.key, a.label),
      default: Boolean(a.default),
    })),
  }));
}

/** List endpoints answer with a bare array; tolerate `{ users | roles | data: [...] }` too. */
function list<T>(raw: unknown, key: string): T[] {
  if (Array.isArray(raw)) return raw as T[];
  const obj = (raw ?? {}) as Record<string, unknown>;
  const inner = obj[key] ?? obj.data;
  return Array.isArray(inner) ? (inner as T[]) : [];
}

export const INVITE_EMAIL_EXISTS = 'Someone with this email is already a user or has an invitation.';

/** USER_NOT_FOUND means "this reset link is gone" elsewhere; here it means the member no longer exists. */
async function member<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (e) {
    if (e instanceof ApiError && e.codes.includes('USER_NOT_FOUND')) {
      throw new ApiError('This user no longer exists. Refresh the list.', e.status, e.codes, {}, e.payloads);
    }
    throw e;
  }
}

export function roleBody(input: RoleInput) {
  return {
    roleName: input.name.trim(),
    roleDescription: input.description.trim(),
    permissions: input.permissions.map((p) => ({
      subject: p.subject,
      ability: p.ability,
      value: p.value,
      ...(p.permissionId !== undefined ? { permissionId: p.permissionId } : {}),
    })),
  };
}

export const engineMembers: MembersSource = {
  async currentUser() {
    const raw = await request<{
      id: number;
      firstName?: string | null;
      lastName?: string | null;
      email: string;
    }>('GET', '/api/auth/account');
    return {
      id: raw.id ?? null,
      firstName: raw.firstName ?? '',
      lastName: raw.lastName ?? '',
      email: raw.email ?? '',
    };
  },
  async listUsers() {
    return list<RawTeamUser>(await request<unknown>('GET', '/api/users'), 'users').map(mapTeamUser);
  },
  async getUser(id) {
    const raw = await member(
      request<RawTeamUser | { user: RawTeamUser }>('GET', '/api/users/{id}', { path: { id } }),
    );
    return mapTeamUser('user' in raw ? raw.user : raw);
  },
  async editUser(id, input) {
    await member(
      request('PUT', '/api/users/{id}', {
        path: { id },
        body: {
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim(),
          email: input.email,
          roleId: input.roleId,
        },
      }),
    );
  },
  async deleteUser(id) {
    await member(request('DELETE', '/api/users/{id}', { path: { id } }));
  },
  async activateUser(id) {
    await member(request('PUT', '/api/users/{id}/activate', { path: { id } }));
  },
  async inactivateUser(id) {
    await member(request('PUT', '/api/users/{id}/inactivate', { path: { id } }));
  },
  async inviteUser(input) {
    try {
      await request('PATCH', '/api/invite', { body: { email: input.email.trim(), roleId: input.roleId } });
    } catch (e) {
      // EMAIL_EXISTS reads "sign in or reset" on the sign-up page; here it means a user or invite has the email.
      if (e instanceof ApiError && e.codes.includes('EMAIL_EXISTS')) {
        throw new ApiError(INVITE_EMAIL_EXISTS, e.status, e.codes, { email: INVITE_EMAIL_EXISTS });
      }
      throw e;
    }
  },
  async resendInvite(id) {
    await member(request('POST', '/api/invite/users/{id}/resend', { path: { id } }));
  },
  async listRoles() {
    return list<RawRole>(await request<unknown>('GET', '/api/roles'), 'roles').map(mapRole);
  },
  async getRole(id) {
    const raw = await request<RawRole | { role: RawRole }>('GET', '/api/roles/{id}', { path: { id } });
    return mapRole('role' in raw && raw.role ? raw.role : (raw as RawRole));
  },
  async permissionsSchema() {
    return mapSchema(
      list<RawSubject>(await request<unknown>('GET', '/api/roles/permissions/schema'), 'schema'),
    );
  },
  async createRole(input) {
    const raw = await request<{ data?: { id: number }; id?: number }>('POST', '/api/roles', {
      body: roleBody(input),
    });
    return { id: Number(raw.data?.id ?? raw.id) };
  },
  async editRole(id, input) {
    const raw = await request<{ data?: { id: number }; id?: number }>('PUT', '/api/roles/{id}', {
      path: { id },
      body: roleBody(input),
    });
    return { id: Number(raw.data?.id ?? raw.id ?? id) };
  },
  async deleteRole(id) {
    await request('DELETE', '/api/roles/{id}', { path: { id } });
  },
  async changePassword(currentPassword, newPassword) {
    const raw = await request<{ changed?: boolean; token?: string | null; signInRequired?: boolean }>(
      'POST',
      '/api/ob/auth/password',
      { body: { currentPassword, newPassword } },
    );
    return { token: raw.token || null, signInRequired: raw.signInRequired === true };
  },
};
