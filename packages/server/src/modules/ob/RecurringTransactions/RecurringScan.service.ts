import { Inject, Injectable, Logger } from '@nestjs/common';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { RecurringQueue } from './RecurringQueue.service';

/**
 * Evenbooks B4: enqueues a generation job for every initialized, active tenant, run as the owner
 * (the same tenant and user selection as the engine's recurring invoices scan).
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
  ) {}

  async scan(): Promise<void> {
    const tenants = await this.tenantModel
      .query()
      .whereNotNull('initializedAt')
      .whereNotNull('seededAt')
      .where((b) => b.where('isInactive', false).orWhereNull('isInactive'))
      .where((b) => b.where('isDeleting', false).orWhereNull('isDeleting'));

    for (const tenant of tenants) {
      const user = await this.findTenantUser(tenant.id);
      if (!user) {
        this.logger.warn(
          `Skipping recurring transactions for ${tenant.organizationId}: no active user.`,
        );
        continue;
      }
      await this.queue.enqueueTenant({
        organizationId: tenant.organizationId,
        userId: user.id,
      });
    }
  }

  private async findTenantUser(tenantId: number): Promise<SystemUser | null> {
    const membership = await this.userTenantModel
      .query()
      .where('tenantId', tenantId)
      .orderByRaw("CASE WHEN role = 'owner' THEN 0 ELSE 1 END")
      .first();
    if (membership) {
      const user = await this.systemUserModel
        .query()
        .findById(membership.userId)
        .modify('active');
      if (user) return user;
    }
    return this.systemUserModel
      .query()
      .where('tenantId', tenantId)
      .modify('active')
      .orderBy('id', 'ASC')
      .first();
  }
}
