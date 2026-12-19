import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { Scope } from '@nestjs/common';
import { ClsService, UseCls } from 'nestjs-cls';
import {
  DeleteWorkspaceQueue,
  DeleteWorkspaceQueueJobPayload,
} from '../Workspaces.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { CompanyDeletionService } from '@/modules/ob/CompanyDeletion/CompanyDeletion.service';
import { DeleteWorkspaceService } from '../commands/DeleteWorkspace.service';

@Processor({
  name: DeleteWorkspaceQueue,
  scope: Scope.REQUEST,
})
export class DeleteWorkspaceProcessor extends WorkerHost {
  constructor(
    private readonly deleteWorkspaceService: DeleteWorkspaceService,
    private readonly clsService: ClsService,
    private readonly companyDeletion: CompanyDeletionService,
  ) {
    super();
  }

  @UseCls()
  async process(job: Job<DeleteWorkspaceQueueJobPayload>) {
    console.log('Processing workspace deletion job:', job.id);

    this.clsService.set('organizationId', job.data.organizationId);
    this.clsService.set('userId', job.data.userId);

    try {
      await this.deleteWorkspaceService.deleteWorkspace(job.data);
      console.log('Workspace deletion completed successfully:', job.id);
    } catch (error) {
      console.error('Error processing workspace deletion job:', error);
      // Evenbooks: a refusal stays one, so it is not tried again. With no
      // attempt left the company can be used again.
      const isRefused =
        error instanceof ServiceError || error instanceof UnrecoverableError;
      const isLastAttempt = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
      if (isRefused || isLastAttempt) {
        await this.companyDeletion.release(job.data.organizationId);
        await this.companyDeletion.reportLeftDatabase(job.data);
      }
      if (error instanceof ServiceError) {
        throw new UnrecoverableError(error.message || error.errorType);
      }
      throw error; // Re-throw to mark job as failed
    }
  }
}
