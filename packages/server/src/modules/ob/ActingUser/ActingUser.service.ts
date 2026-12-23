import { Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { withoutPendingInvites } from '@/modules/ob/PendingInvites/pendingInvites';

/**
 * Evenbooks: the user that work nobody signed in for runs as, such as a payment
 * webhook or a recurring invoice.
 *
 * Membership decides: `users.tenant_id` is only the company a user started in,
 * so the owner of a second company isn't found through it.
 */
@Injectable()
export class ActingUserService {
  constructor(
    private readonly cls: ClsService,

    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
  ) {}

  /**
   * The active users of a company, best first: its owner, its other members,
   * then older accounts that are in no company but started in this one.
   */
  async candidates(tenantId: number): Promise<SystemUser[]> {
    const memberships = await this.userTenantModel
      .query()
      .where({ tenantId })
      .orderByRaw("CASE WHEN role = 'owner' THEN 0 ELSE 1 END")
      .orderBy('userId');
    const memberIds = memberships.map(({ userId }) => Number(userId));
    const members = await this.usable().whereIn('id', memberIds);
    members.sort(
      (a, b) =>
        memberIds.indexOf(Number(a.id)) - memberIds.indexOf(Number(b.id)),
    );
    // Somebody who left this company for another one keeps its `tenant_id`.
    const older = await this.usable()
      .where({ tenantId })
      .whereNotExists(
        UserTenant.query().whereColumn('user_tenants.userId', 'users.id'),
      )
      .orderBy('id');
    return [...members, ...older];
  }

  /**
   * The first candidate that is also active in the company's own users table,
   * which roles and "created by" use. Leaves the caller's context as it is.
   */
  async find(tenant: TenantModel): Promise<SystemUser | undefined> {
    const candidates = await this.candidates(tenant.id);
    if (!candidates.length) return undefined;

    return this.cls.run(async () => {
      this.cls.set('organizationId', tenant.organizationId);
      return this.firstInCompany(candidates);
    });
  }

  /** Switches the context to the company and the user found for it. */
  async actAs(tenant: TenantModel): Promise<void> {
    const user = await this.find(tenant);
    this.cls.set('organizationId', tenant.organizationId);
    if (!user) {
      throw new Error(
        `Organization ${tenant.organizationId} has no active user to act as.`,
      );
    }
    this.cls.set('userId', user.id);
  }

  private async firstInCompany(
    candidates: SystemUser[],
  ): Promise<SystemUser | undefined> {
    const own = await this.tenantUserModel()
      .query()
      .where('active', true)
      .whereIn(
        'systemUserId',
        candidates.map(({ id }) => id),
      );
    const ids = new Set(own.map(({ systemUserId }) => Number(systemUserId)));
    return candidates.find(({ id }) => ids.has(Number(id)));
  }

  private usable() {
    return this.systemUserModel
      .query()
      .modify('active')
      .modify(withoutPendingInvites);
  }
}
