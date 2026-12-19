import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import { DeleteWorkspaceQueue } from '@/modules/EE/Workspaces/Workspaces.types';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { CompanyDeletionService } from './CompanyDeletion.service';
import { withTimeout } from './withTimeout';

export const COMPANY_DELETION_SWEEP = 'ob-company-deletion-sweep';
export const QUEUE_READ_TIMEOUT_MS = 10 * 1000;

/**
 * Gives back companies that are marked as being deleted while no job will
 * delete them: the server died at the wrong moment, or Redis lost the job.
 * When the queue can't be read, nothing is given back.
 */
@Injectable()
export class CompanyDeletionSweep implements OnApplicationBootstrap {
  private readonly logger = new Logger(CompanyDeletionSweep.name);
  private running: Promise<void> | null = null;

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
      );
    }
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
