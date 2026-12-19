import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobsOptions, Queue } from 'bullmq';
import { ADD_JOB_TIMEOUT_MS } from '@/modules/EE/Workspaces/commands/DeleteWorkspaceJob.service';
import {
  DeleteWorkspaceQueue,
  DeleteWorkspaceQueueJobPayload,
} from '@/modules/EE/Workspaces/Workspaces.types';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { CompanyDeletionService } from './CompanyDeletion.service';
import { withTimeout } from './withTimeout';

export const COMPANY_DELETION_SWEEP = 'ob-company-deletion-sweep';
export const QUEUE_READ_TIMEOUT_MS = 10 * 1000;
/**
 * Of a deletion that is queued again. It is only done once, so the last attempt
 * is about 85 minutes after the first. A failed job stays, and its id keeps
 * another one from being added.
 */
export const REQUEUED_JOB_OPTIONS: JobsOptions = {
  attempts: 10,
  backoff: { type: 'exponential', delay: 10 * 1000 },
  removeOnComplete: true,
  removeOnFail: false,
};

/**
 * Gives back companies that are marked as being deleted while no job will
 * delete them: the server died at the wrong moment, or Redis lost the job.
 * One whose database is gone can't be used again, so its deletion is queued
 * again instead. When the queue can't be read, nothing is changed.
 */
@Injectable()
export class CompanyDeletionSweep implements OnApplicationBootstrap {
  private readonly logger = new Logger(CompanyDeletionSweep.name);
  private running: Promise<void> | null = null;
  /** Failed jobs already warned about, once per server process. */
  private readonly warnedFailed = new Set<string>();

  constructor(
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    @InjectQueue(DeleteWorkspaceQueue)
    private readonly queue: Queue,
    private readonly companyDeletion: CompanyDeletionService,
  ) {}

  /** Not awaited, so the server starts without Redis too. */
  onApplicationBootstrap(): void {
    void this.sweep();
  }

  /** Never throws. One at a time: a second call waits for the first. */
  @Cron('*/5 * * * *', { name: COMPANY_DELETION_SWEEP })
  sweep(): Promise<void> {
    this.running ??= this.releaseAbandoned()
      .catch((error) =>
        this.logger.error(
          `Could not look for abandoned deletions: ${(error as Error)?.message}`,
        ),
      )
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async releaseAbandoned(): Promise<void> {
    const marked = await this.tenantModel
      .query()
      .select('id', 'organizationId')
      .where({ isDeleting: true });
    if (!marked.length) return;

    // A company is marked in the same transaction that adds its job. So the job
    // of every company found above is in the queue by now.
    const live = await this.findLive();
    for (const { organizationId } of marked) {
      if (live.has(organizationId)) continue;
      // Read again under the lock: it may have been asked for once more.
      await this.companyDeletion.release(
        organizationId,
        async () => !(await this.findLive()).has(organizationId),
        (job) => this.requeue(job),
      );
    }
  }

  /** Once for a company: not when an earlier one has failed. */
  private async requeue(job: DeleteWorkspaceQueueJobPayload): Promise<void> {
    const jobId = `requeue-${job.tenantId}`;
    const earlier = await withTimeout(
      this.queue.getJob(jobId),
      QUEUE_READ_TIMEOUT_MS,
      'Reading the deletion job',
    );
    if (earlier) {
      // Waiting or active: it will run. Failed: it stays failed until someone acts.
      if (
        await withTimeout(
          earlier.isFailed(),
          QUEUE_READ_TIMEOUT_MS,
          'Reading the deletion job state',
        )
      ) {
        if (this.warnedFailed.has(jobId)) return;
        this.warnedFailed.add(jobId);
        this.logger.warn(
          `The deletion of company ${job.tenantId} has failed (job ${jobId}) and needs an operator.`,
        );
      }
      return;
    }
    await withTimeout(
      this.queue.add('delete-workspace', job, {
        ...REQUEUED_JOB_OPTIONS,
        jobId,
      }),
      ADD_JOB_TIMEOUT_MS,
      'Adding the deletion job',
    );
    this.logger.warn(
      `The database of company ${job.tenantId} is gone. Its deletion is queued again, as job ${jobId}.`,
    );
  }

  /**
   * The companies that a job still deletes. One that waits, for its next
   * attempt or for a suspended company, is a delayed job.
   */
  private async findLive(): Promise<Set<string>> {
    const jobs = await withTimeout(
      this.queue.getJobs(
        ['active', 'waiting', 'paused', 'delayed', 'prioritized'],
        0,
        -1,
      ),
      QUEUE_READ_TIMEOUT_MS,
      'Reading the deletion jobs',
    );
    return new Set(
      jobs.map((job) => {
        const organizationId = job?.data?.organizationId;
        // It could be the job of any company.
        if (!organizationId) throw new Error('A deletion job is unreadable.');
        return String(organizationId);
      }),
    );
  }
}
