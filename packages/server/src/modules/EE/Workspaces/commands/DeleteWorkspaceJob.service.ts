import { JobsOptions, Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenantDBManager } from '@/modules/TenantDBManager/TenantDBManager';
import {
  DeleteWorkspaceQueue,
  DeleteWorkspaceQueueJobPayload,
} from '../Workspaces.types';
import { events } from '@/common/events/events';
import { WorkspacesError } from '../Workspaces.constants';
import { CompanyDeletionService } from '@/modules/ob/CompanyDeletion/CompanyDeletion.service';
import { withTimeout } from '@/modules/ob/CompanyDeletion/withTimeout';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { MemberAccessService } from '@/modules/ob/MemberAccess/MemberAccess.service';

/** Evenbooks: the last attempt is about 2.5 minutes after the first. */
export const DELETE_WORKSPACE_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 10 * 1000 },
};
export const ADD_JOB_TIMEOUT_MS = 10 * 1000;

interface DeleteWorkspaceResult {
  jobId: string | number;
  organizationId: string;
}

@Injectable()
export class DeleteWorkspaceJobService {
  constructor(
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    @InjectQueue(DeleteWorkspaceQueue)
    private readonly deleteWorkspaceQueue: Queue,

    private readonly eventEmitter: EventEmitter2,

    private readonly suspensions: TenantSuspensionService,

    private readonly companyDeletion: CompanyDeletionService,

    private readonly tenantDBManager: TenantDBManager,

    private readonly memberAccess: MemberAccessService,
  ) {}

  /**
   * Initiates a workspace deletion by enqueueing a job.
   * Only the owner can delete a workspace.
   * @param {number} userId - The user id requesting deletion.
   * @param {string} requestedId - The organization id to delete, as typed.
   * @param {string} currentId - The organization id the request is made from.
   * @returns {Promise<DeleteWorkspaceResult>} - Returns the job id and organization id.
   */
  async initiateDelete(
    userId: number,
    requestedId: string,
    currentId?: string,
  ): Promise<DeleteWorkspaceResult> {
    const tenant = await this.tenantModel
      .query()
      .findOne({ organizationId: requestedId });

    if (!tenant) {
      throw new ServiceError(WorkspacesError.WORKSPACE_NOT_FOUND);
    }
    // Evenbooks: the database of the system ignores case, and the name of a
    // company's database doesn't. So only the stored id is used from here.
    const { organizationId } = tenant;
    const current =
      currentId &&
      (await this.tenantModel.query().findOne({ organizationId: currentId }));
    if (current && current.id === tenant.id) {
      throw new ServiceError(
        WorkspacesError.CANNOT_DELETE_CURRENT_ORGANIZATION,
        'Cannot delete the current organization',
      );
    }

    const membership = await this.userTenantModel
      .query()
      .findOne({ userId, tenantId: tenant.id });

    if (!membership || membership.role !== 'owner') {
      throw new ServiceError(WorkspacesError.NOT_WORKSPACE_OWNER);
    }
    // Evenbooks: the guards check the company in the header, not this one.
    await this.suspensions.assertTenantNotSuspended(tenant.id);
    await this.memberAccess.assertActive(userId, organizationId);

    // Check if workspace is already being deleted.
    if (tenant.isDeleting) {
      throw new ServiceError(WorkspacesError.WORKSPACE_DELETING);
    }

    // Emit workspace deleting event.
    await this.eventEmitter.emitAsync(events.workspace.deleting, {
      organizationId,
      userId,
      tenantId: tenant.id,
    });

    // Mark the tenant as being deleted, and enqueue the deletion job.
    const job = await this.tenantModel.transaction(async (trx) => {
      // Evenbooks: suspending locks the row too, so it is checked again here.
      const locked = await this.tenantModel
        .query(trx)
        .select('id', 'isDeleting')
        .findById(tenant.id)
        .forUpdate();
      if (!locked) {
        throw new ServiceError(WorkspacesError.WORKSPACE_NOT_FOUND);
      }
      // Of two requests at once only one gets the job.
      if (locked.isDeleting) {
        throw new ServiceError(WorkspacesError.WORKSPACE_DELETING);
      }
      await this.suspensions.assertTenantNotSuspended(tenant.id, trx);
      await this.companyDeletion.assertNoPaidSubscription(tenant.id, trx);
      await this.tenantModel.query(trx).findById(tenant.id).patch({
        isDeleting: true,
      });
      // Evenbooks: before the commit, so a marked company always has a job. The
      // job waits for this lock, and does nothing if the company is not marked:
      // it can be there after a rollback, when adding it took too long. It has
      // no id of its own, so such a job doesn't stop the next request.
      return withTimeout(
        this.deleteWorkspaceQueue.add(
          'delete-workspace',
          {
            organizationId,
            userId,
            tenantId: tenant.id,
            databaseName: this.tenantDBManager.getDatabaseName(tenant),
          } as DeleteWorkspaceQueueJobPayload,
          DELETE_WORKSPACE_JOB_OPTIONS,
        ),
        ADD_JOB_TIMEOUT_MS,
        'Adding the deletion job',
      );
    });

    return {
      jobId: job.id!,
      organizationId,
    };
  }
}
