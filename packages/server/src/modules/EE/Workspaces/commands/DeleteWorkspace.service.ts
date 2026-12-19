import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenantDBManager } from '@/modules/TenantDBManager/TenantDBManager';
import { events } from '@/common/events/events';
import { WorkspacesError } from '../Workspaces.constants';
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
  ) {}

  /**
   * Deletes a workspace (organization). Only the owner of the workspace
   * is permitted to delete it.
   * - Drops the physical tenant database.
   * - Deletes the tenant row (cascades to user_tenants).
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
      // Delete the tenant row — cascades to user_tenants via FK. Before the
      // database, so nothing is dropped when the row can't be deleted.
      await this.tenantModel.query(trx).deleteById(tenant.id);

      // Drop the physical tenant database if it exists.
      await this.tenantDBManager.dropDatabaseIfExists();
      return true;
    });
    if (!deleted) {
      this.logger.log(`The deletion of company ${tenant.id} was cancelled.`);
      return;
    }

    // Emit workspace deleted event.
    await this.eventEmitter.emitAsync(events.workspace.deleted, {
      organizationId,
      userId,
      tenantId: tenant.id,
    });
  }
}
