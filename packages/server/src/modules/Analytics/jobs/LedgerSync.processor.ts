import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import {
  ILedgerAnalyticsSyncJobPayload,
  LedgerAnalyticsSyncQueue,
} from '../Analytics.constants';
import { LedgerAnalyticsSyncService } from '../services/LedgerAnalyticsSync.service';
import { TenantConnectionFactory } from '../services/TenantConnectionFactory';
import { LedgerAnalyticsDirtySet } from '../services/LedgerAnalyticsDirtySet.service';
import { ClickHouseSchemaService } from '../services/ClickHouseSchema.service';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';

@Processor({ name: LedgerAnalyticsSyncQueue })
export class LedgerSyncProcessor extends WorkerHost {
  private readonly logger = new Logger('LedgerAnalytics');

  constructor(
    private readonly syncService: LedgerAnalyticsSyncService,
    private readonly tenantConnectionFactory: TenantConnectionFactory,
    private readonly dirtySet: LedgerAnalyticsDirtySet,
    private readonly schemaService: ClickHouseSchemaService,
    private readonly suspensions: TenantSuspensionService,
  ) {
    super();
  }

  /**
   * Processes the ledger sync job: upserts the accounts dimensions
   * and inserts the ledger deltas of the organization.
   * @param {Job<ILedgerAnalyticsSyncJobPayload>} job
   */
  async process(job: Job<ILedgerAnalyticsSyncJobPayload>): Promise<void> {
    // Skip the jobs queued before the ClickHouse integration was disabled.
    if (!this.schemaService.isEnabled()) return;

    const { organizationId, deltas, accountIds } = job.data;

    // Evenbooks: dropped, not held. The rebuild after the reactivation reads
    // these amounts from the books, and a held job would add them once more.
    if (!(await this.mayRun(organizationId))) {
      await this.dirtySet.markOrThrow(organizationId);
      return;
    }

    try {
      if (accountIds.length > 0) {
        const tenantKnex =
          this.tenantConnectionFactory.getTenantKnex(organizationId);
        try {
          await this.syncService.syncAccountsDim(
            organizationId,
            tenantKnex,
            accountIds,
          );
        } catch (error) {
          // Dimensions can be repaired by the reconcile job, don't fail
          // the whole job because of a missing dimension row.
          this.logger.warn(
            `Failed to sync accounts dim of org ${organizationId}: ${error.message}`,
          );
        }
      }
      // Evenbooks: a marked organization stays marked. Only a rebuild restores
      // the amounts of the other jobs that were dropped or failed.
      await this.syncService.insertLedgerDeltas(organizationId, deltas);
    } catch (error) {
      this.logger.warn(
        `Failed to sync ledger deltas of org ${organizationId}: ${error.message}`,
      );
      // Mark the organization as dirty so the reconcile job rebuilds it.
      await this.dirtySet.mark(organizationId);
      throw error;
    }
  }

  /** Evenbooks: not while it is suspended, or when that can't be read. */
  private async mayRun(organizationId: string): Promise<boolean> {
    try {
      return !(await this.suspensions.isOrganizationSuspended(organizationId));
    } catch {
      return false;
    }
  }
}
