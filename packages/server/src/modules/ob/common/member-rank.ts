import {
  UserTenant,
  UserTenantRole,
} from '@/modules/System/models/UserTenant.model';

/**
 * Evenbooks M8 P5a: a member's rank in a company, from `user_tenants.role`.
 * Shared by the member-management rules (ob/Members); same semantics as
 * Banking's `outranks` in ob/Security/AdminTwoFactorReset.service.ts.
 */
export const MEMBER_RANK: Record<UserTenantRole, number> = {
  owner: 2,
  member: 1,
};

const rankOf = (role: UserTenantRole | null | undefined): number =>
  MEMBER_RANK[role ?? 'member'] ?? MEMBER_RANK.member;

/**
 * True when the target's company role ranks above the actor's, e.g. an admin
 * who is a plain member acting on the company owner. Unknown or missing roles
 * count as `member`.
 */
export function outranks(
  targetRole: UserTenantRole | null | undefined,
  actorRole: UserTenantRole | null | undefined,
): boolean {
  return rankOf(targetRole) > rankOf(actorRole);
}

/** `UserTenant`, or a stand-in with the same `query().findOne()`. */
interface UserTenantQueryable {
  query(): any;
}

/**
 * The company role of a system user, or undefined when they are not a member
 * (e.g. a pending invite has no system user yet).
 */
export async function companyRole(
  userId: number | null | undefined,
  tenantId: number,
  userTenantModel: UserTenantQueryable = UserTenant,
): Promise<UserTenantRole | undefined> {
  if (!userId) return undefined;
  const membership: { role?: UserTenantRole } | undefined =
    await userTenantModel
      .query()
      .findOne({ userId: Number(userId), tenantId: Number(tenantId) });
  return membership?.role;
}
