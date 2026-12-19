import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenantDBManager } from '@/modules/TenantDBManager/TenantDBManager';
import { events } from '@/common/events/events';
import { WorkspacesError } from '../Workspaces.constants';
import { DeleteWorkspaceQueueJobPayload } from '../Workspaces.types';
import { CompanyDeletionService } from '@/modules/ob/CompanyDeletion/CompanyDeletion.service';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';

@Injectable()
export class DeleteWorkspaceService {
  private readonly logger = new Logger(DeleteWorkspaceService.name);

  constructor(
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    private readonly tenantDBManager: TenantDBManager,
    private readonly eventEmitter: EventEmitter2,
    private readonly suspensions: TenantSuspensionService,
    private readonly companyDeletion: CompanyDeletionService,
  ) {}

  /**
   * Deletes a workspace (organization). Only the owner of the workspace
   * is permitted to delete it.
   * - Deletes the tenant row (cascades to what belongs to it).
   * - Drops the physical tenant database.
   *
   * Evenbooks: safe to run again. After an attempt that deleted the row, only
   * the database is left to drop.
   */
  async deleteWorkspace(job: DeleteWorkspaceQueueJobPayload): Promise<void> {
    const { userId, organizationId } = job;
    const tenant = await this.tenantModel.query().findOne({ organizationId });

    if (!tenant) {
      // A job from before it had these can't tell whose database it is.
      if (!job.tenantId || !job.databaseName) {
        throw new ServiceError(WorkspacesError.WORKSPACE_NOT_FOUND);
      }
      await this.finish(job);
      return;
    }
    // Evenbooks: suspending a company locks its row too, and cancels the
    // deletion. So either the company is deleted before it can be suspended,
    // or the deletion sees here that it was cancelled.
    const deleted = await this.tenantModel.transaction(async (trx) => {
      const locked = await this.tenantModel
        .query(trx)
        .findById(tenant.id)
        .forUpdate();
      // Gone: another job of the company deleted it, and drops its database.
      if (
        !locked?.isDeleting ||
        (await this.suspensions.find(tenant.id, trx))
      ) {
        return false;
      }
      const membership = await this.userTenantModel
        .query(trx)
        .findOne({ userId, tenantId: tenant.id });

      if (!membership || membership.role !== 'owner') {
        throw new ServiceError(WorkspacesError.NOT_WORKSPACE_OWNER);
      }
      await this.companyDeletion.assertNoPaidSubscription(tenant.id, trx);
      await this.companyDeletion.releaseUsers(tenant.id, trx);

      // Delete the tenant row — cascades via FK. The metadata has no FK.
      await locked.$relatedQuery('metadata', trx).delete();
      await this.tenantModel.query(trx).deleteById(tenant.id);

      // Before the commit: after a crash only the job names the database too.
      this.logger.log(
        `Deleting company ${tenant.id}. Its database ${this.tenantDBManager.getDatabaseName(tenant)} is dropped next.`,
      );
      return true;
    });
    if (!deleted) {
      this.logger.log(`The deletion of company ${tenant.id} was cancelled.`);
      return;
    }
    await this.finish({
      // Not the one of the job, which can be in another case.
      organizationId: tenant.organizationId,
      userId,
      tenantId: tenant.id,
      databaseName: this.tenantDBManager.getDatabaseName(tenant),
    });
  }

  /**
   * Evenbooks: what is left after the commit. The books must not be gone while
   * the company is still there, and a drop waits for every open transaction in
   * the database.
   */
  private async finish(job: DeleteWorkspaceQueueJobPayload): Promise<void> {
    const { organizationId, userId, tenantId } = job;
    try {
      await this.companyDeletion.dropDatabase(job);
    } finally {
      // The company is gone, whether or not its database is.
      await this.eventEmitter.emitAsync(events.workspace.deleted, {
        organizationId,
        userId,
        tenantId,
      });
    }
  }
}
