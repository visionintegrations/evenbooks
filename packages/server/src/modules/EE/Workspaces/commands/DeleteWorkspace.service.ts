import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenantDBManager } from '@/modules/TenantDBManager/TenantDBManager';
import { events } from '@/common/events/events';
import { WorkspacesError } from '../Workspaces.constants';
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
   */
  async deleteWorkspace(userId: number, organizationId: string): Promise<void> {
    const tenant = await this.tenantModel.query().findOne({ organizationId });

    if (!tenant) {
      throw new ServiceError(WorkspacesError.WORKSPACE_NOT_FOUND);
    }
    const membership = await this.userTenantModel
      .query()
      .findOne({ userId, tenantId: tenant.id });

    if (!membership || membership.role !== 'owner') {
      throw new ServiceError(WorkspacesError.NOT_WORKSPACE_OWNER);
    }
    const databaseName = this.tenantDBManager.getDatabaseName(tenant);

    // Evenbooks: suspending a company locks its row too, and cancels the
    // deletion. So either the company is deleted before it can be suspended,
    // or the deletion sees here that it was cancelled.
    const deleted = await this.tenantModel.transaction(async (trx) => {
      const locked = await this.tenantModel
        .query(trx)
        .findById(tenant.id)
        .forUpdate();
      if (!locked) {
        throw new ServiceError(WorkspacesError.WORKSPACE_NOT_FOUND);
      }
      if (!locked.isDeleting || (await this.suspensions.find(tenant.id, trx))) {
        return false;
      }
      await this.companyDeletion.assertNoPaidSubscription(tenant.id, trx);
      await this.companyDeletion.moveUsers(tenant.id, trx);

      // Delete the tenant row — cascades via FK. The metadata has no FK.
      await locked.$relatedQuery('metadata', trx).delete();
      await this.tenantModel.query(trx).deleteById(tenant.id);

      // Before the commit: after a crash nothing else names the database.
      this.logger.log(
        `Deleting company ${tenant.id}. Its database ${databaseName} is dropped next.`,
      );
      return true;
    });
    if (!deleted) {
      this.logger.log(`The deletion of company ${tenant.id} was cancelled.`);
      return;
    }

    // Drop the physical tenant database if it exists. Only after the commit:
    // the books must not be gone while the company is still there, and a drop
    // waits for every open transaction in the database.
    try {
      await this.tenantDBManager.dropDatabaseOf(tenant);
    } catch (error) {
      this.logger.error(
        `Company ${tenant.id} is deleted, but its database ${databaseName} could not be dropped. Drop it by hand. ${(error as Error)?.message}`,
      );
    }

    // Emit workspace deleted event.
    await this.eventEmitter.emitAsync(events.workspace.deleted, {
      organizationId,
      userId,
      tenantId: tenant.id,
    });
  }
}
