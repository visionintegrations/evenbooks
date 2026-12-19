import { Inject, Injectable, Logger } from '@nestjs/common';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { ReportScheduleQueue } from './ReportScheduleQueue.service';

/**
 * Evenbooks M7.4e: enqueues a run for every initialized, active tenant. The job runs in the tenant context as
 * its active owner; each schedule then renders as its own owner (see ReportScheduleRunner).
 */
@Injectable()
export class ReportScheduleScan {
  private readonly logger = new Logger(ReportScheduleScan.name);

  constructor(
    private readonly queue: ReportScheduleQueue,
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
      await this.queue.enqueueTenant({ organizationId: tenant.organizationId });
    }
  }

  /** The active owner's system user id for the organization, or null. */
  async ownerUserId(organizationId: string): Promise<number | null> {
    const tenant = await this.tenantModel.query().findOne({ organizationId });
    if (!tenant) return null;
    const membership = await this.userTenantModel
      .query()
      .where({ tenantId: tenant.id, role: 'owner' })
      .first();
    if (!membership) return null;
    const user = await this.systemUserModel
      .query()
      .findById(membership.userId)
      .modify('active');
    if (!user) {
      this.logger.warn(
        `Report schedules for ${organizationId}: no active owner.`,
      );
    }
    return user?.id ?? null;
  }
}
