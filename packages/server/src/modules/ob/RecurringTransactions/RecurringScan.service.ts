import { Inject, Injectable, Logger } from '@nestjs/common';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { RecurringQueue } from './RecurringQueue.service';

/**
 * Evenbooks B4: enqueues a generation job for every initialized, active tenant, run as its owner.
 * A tenant with no active owner is skipped with a warning.
 */
@Injectable()
export class RecurringScan {
  private readonly logger = new Logger(RecurringScan.name);

  constructor(
    private readonly queue: RecurringQueue,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    private readonly suspensions: TenantSuspensionService,
  ) {}

  async scan(): Promise<void> {
    const tenants = await this.tenantModel
      .query()
      .whereNotNull('initializedAt')
      .whereNotNull('seededAt')
      .where((b) => b.where('isInactive', false).orWhereNull('isInactive'))
      .where((b) => b.where('isDeleting', false).orWhereNull('isDeleting'));

    // Evenbooks: a suspended company catches up after it is reactivated.
    for (const tenant of await this.suspensions.withoutSuspended(tenants)) {
      const user = await this.findTenantUser(tenant.id);
      if (!user) {
        this.logger.warn(
          `Skipping recurring transactions for ${tenant.organizationId}: no active owner.`,
        );
        continue;
      }
      await this.queue.enqueueTenant({
        organizationId: tenant.organizationId,
      });
    }
  }

  /** The active owner's system user id for the organization, or null. */
  async ownerUserId(organizationId: string): Promise<number | null> {
    const tenant = await this.tenantModel.query().findOne({ organizationId });
    if (!tenant) return null;
    const user = await this.findTenantUser(tenant.id);
    return user?.id ?? null;
  }

  /**
   * The organization owner, when active. No fallback to another user: generated transactions are
   * attributed to the acting user, so an arbitrary member must not be picked.
   */
  private async findTenantUser(tenantId: number): Promise<SystemUser | null> {
    const membership = await this.userTenantModel
      .query()
      .where({ tenantId, role: 'owner' })
      .first();
    if (!membership) return null;
    const user = await this.systemUserModel
      .query()
      .findById(membership.userId)
      .modify('active');
    return user ?? null;
  }
}
