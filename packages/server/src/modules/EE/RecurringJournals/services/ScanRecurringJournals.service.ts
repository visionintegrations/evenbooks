import { Inject, Injectable, Logger } from '@nestjs/common';
import { ActingUserService } from '@/modules/ob/ActingUser/ActingUser.service';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { RecurringJournalsQueue } from './RecurringJournalsQueue.service';

@Injectable()
export class ScanRecurringJournals {
  private readonly logger = new Logger(ScanRecurringJournals.name);

  constructor(
    private readonly recurringJournalsQueue: RecurringJournalsQueue,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    private readonly actingUser: ActingUserService,
    private readonly suspensions: TenantSuspensionService,
  ) {}

  /**
   * Enqueues a processing job for every initialized, active tenant.
   */
  public async scan(): Promise<void> {
    const tenants = await this.tenantModel
      .query()
      .whereNotNull('initializedAt')
      .whereNotNull('seededAt')
      .where((builder) => {
        builder.where('isInactive', false).orWhereNull('isInactive');
      })
      .where((builder) => {
        builder.where('isDeleting', false).orWhereNull('isDeleting');
      });

    // Evenbooks: a suspended company catches up after it is reactivated.
    for (const tenant of await this.suspensions.withoutSuspended(tenants)) {
      const user = await this.findTenantUser(tenant);

      if (!user) {
        this.logger.warn(
          `Skipping recurring journals scan for tenant ${tenant.organizationId}: no active user.`,
        );
        continue;
      }

      await this.recurringJournalsQueue.enqueueTenant({
        organizationId: tenant.organizationId,
        userId: user.id,
      });
    }
  }

  /**
   * Finds the user to run as, preferring the workspace owner. A company that
   * can't be read is skipped, so the others are still queued.
   */
  private async findTenantUser(
    tenant: TenantModel,
  ): Promise<SystemUser | undefined> {
    try {
      return await this.actingUser.find(tenant);
    } catch (error) {
      this.logger.error(
        `Recurring journals scan failed for tenant ${tenant.organizationId}.`,
        error instanceof Error ? error.stack : String(error),
      );
      return undefined;
    }
  }
}
