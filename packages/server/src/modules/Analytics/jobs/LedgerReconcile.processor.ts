import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import knex, { Knex } from 'knex';
import { ConfigService } from '@nestjs/config';
import {
  ILedgerAnalyticsReconcileJobPayload,
  LedgerAnalyticsReconcileQueue,
} from '../Analytics.constants';
import { LedgerAnalyticsSyncService } from '../services/LedgerAnalyticsSync.service';
import { LedgerAnalyticsDirtySet } from '../services/LedgerAnalyticsDirtySet.service';
import { ClickHouseSchemaService } from '../services/ClickHouseSchema.service';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { DATE_ONLY_COLUMNS_OPTIONS } from '@/common/constants/database.constants';

@Processor({ name: LedgerAnalyticsReconcileQueue })
export class LedgerReconcileProcessor extends WorkerHost {
  private readonly logger = new Logger('LedgerAnalytics');

  constructor(
    private readonly syncService: LedgerAnalyticsSyncService,
    private readonly configService: ConfigService,
    private readonly dirtySet: LedgerAnalyticsDirtySet,
    private readonly schemaService: ClickHouseSchemaService,
    private readonly suspensions: TenantSuspensionService,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {
    super();
  }

  /**
   * Processes the reconcile job: rebuilds the organizations data in
   * ClickHouse from their tenant databases.
   * @param {Job<ILedgerAnalyticsReconcileJobPayload>} job
   */
  async process(job: Job<ILedgerAnalyticsReconcileJobPayload>): Promise<void> {
    // Skip the jobs scheduled before the ClickHouse integration was disabled.
    if (!this.schemaService.isEnabled()) return;

    const { organizationId, all } = job.data;

    if (all) {
      await this.reconcileAllTenants();
      return;
    }
    if (organizationId) {
      await this.reconcileOrganization(organizationId);
      return;
    }
    await this.reconcileDirtyOrganizations();
  }

  /**
   * Reconciles the organizations that were marked as dirty.
   */
  private async reconcileDirtyOrganizations(): Promise<void> {
    const dirtyOrganizations = await this.dirtySet.list();

    if (dirtyOrganizations.length === 0) return;
    this.logger.log(
      `Reconciling ${dirtyOrganizations.length} dirty organizations.`,
    );

    for (const [organizationId, token] of dirtyOrganizations) {
      // Evenbooks: a deleted company has no books to rebuild from.
      if (await this.isDeleted(organizationId)) {
        await this.dirtySet.unmark(organizationId, token);
        continue;
      }
      // Evenbooks: stays marked until it is reactivated.
      if (!(await this.mayOpen(organizationId))) continue;
      const rebuilt = await this.reconcileOrganization(organizationId);
      // Evenbooks: stays marked when it failed, or when a sync job was dropped
      // or failed meanwhile: that marked it with another token.
      if (rebuilt) await this.dirtySet.unmark(organizationId, token);
    }
  }

  /**
   * Reconciles all the initialized tenants.
   */
  private async reconcileAllTenants(): Promise<void> {
    const systemKnex = this.initSystemKnex();

    try {
      const tenants = await systemKnex('tenants')
        .whereNotNull('initializedAt')
        .select('organizationId as organizationId');

      for (const tenant of tenants) {
        // Evenbooks: marked, so it is rebuilt soon after it is reactivated.
        if (!(await this.mayOpen(tenant.organizationId))) {
          await this.dirtySet.mark(tenant.organizationId);
          continue;
        }
        await this.reconcileOrganization(tenant.organizationId);
      }
    } finally {
      await systemKnex.destroy();
    }
  }

  /**
   * Evenbooks: whether the books of the organization may be opened: not while
   * it is suspended, or when that can't be read.
   */
  private async mayOpen(organizationId: string): Promise<boolean> {
    try {
      return !(await this.suspensions.isOrganizationSuspended(organizationId));
    } catch {
      return false;
    }
  }

  /** Evenbooks: false when that can't be read, so the mark is kept. */
  private async isDeleted(organizationId: string): Promise<boolean> {
    try {
      const tenant = await this.tenantModel
        .query()
        .select('id')
        .findOne({ organizationId });
      return !tenant;
    } catch {
      return false;
    }
  }

  /**
   * Rebuilds the given organization data in ClickHouse.
   * @param {string} organizationId
   * @returns {Promise<boolean>} - Evenbooks: whether it was rebuilt.
   */
  private async reconcileOrganization(
    organizationId: string,
  ): Promise<boolean> {
    try {
      await this.syncService.rebuildOrganization(organizationId);
      return true;
    } catch (error) {
      this.logger.warn(
        `Failed to reconcile org ${organizationId}: ${error.message}`,
      );
      return false;
    }
  }

  /**
   * Builds a raw system database connection.
   * @returns {Knex}
   */
  private initSystemKnex(): Knex {
    return knex({
      client: this.configService.get('systemDatabase.client'),
      connection: {
        host: this.configService.get('systemDatabase.host'),
        port: this.configService.get('systemDatabase.port'),
        user: this.configService.get('systemDatabase.user'),
        password: this.configService.get('systemDatabase.password'),
        database: this.configService.get('systemDatabase.databaseName'),
        charset: 'utf8',
        ...DATE_ONLY_COLUMNS_OPTIONS,
      },
      pool: { min: 0, max: 2 },
    });
  }
}
