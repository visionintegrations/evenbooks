import { Inject, Injectable, Logger } from '@nestjs/common';
import { DelayedError, Job, UnrecoverableError } from 'bullmq';
import { SystemPlaidItem } from '@/modules/BankingPlaid/models/SystemPlaidItem';
import { TenantSuspensionService } from '../TenantSuspension.service';
import { TenantAwareWorker } from './TenantAwareWorker';
import { isNotHeld, namesCompany, PLAID_QUEUE } from './tenantJobs';

/** How soon a waiting job looks again. */
export const SUSPENDED_RECHECK_MS = 5 * 60 * 1000;
export const UNREADABLE_RECHECK_MS = 30 * 1000;
/** How long a job that names no company waits before it fails. */
export const UNNAMED_FAILS_AFTER_MS = 60 * 60 * 1000;

const MOVE_TRIES = 3;
const MOVE_PAUSE_MS = 200;

/**
 * Holds the jobs of a suspended company. `TenantAwareWorker` asks before every
 * job: one that has to wait goes back to the queue as a delayed job, which
 * uses up none of its attempts, and looks again later. A job that doesn't say
 * which company it is for never runs: it waits for an hour, then fails.
 */
@Injectable()
export class TenantJobGate {
  private readonly logger = new Logger(TenantJobGate.name);

  constructor(
    private readonly suspensions: TenantSuspensionService,
    @Inject(SystemPlaidItem.name)
    private readonly plaidItemModel: typeof SystemPlaidItem,
  ) {
    // Providers are built before `BullModule` creates the workers of the app.
    TenantAwareWorker.gate = this;
  }

  /**
   * Returns when the job may run. Otherwise delays it and throws
   * `DelayedError`, or fails it for good when it names no company.
   */
  async pass(job: Job, token?: string): Promise<void> {
    const wait = await this.waitFor(job);
    if (!wait) return;
    await this.delay(job, Date.now() + wait, token);
    throw new DelayedError();
  }

  private async waitFor(job: Job): Promise<number> {
    if (isNotHeld(job)) return 0;
    if (!namesCompany(job)) return this.waitUnnamed(job);
    try {
      return (await this.isSuspended(job)) ? SUSPENDED_RECHECK_MS : 0;
    } catch (error) {
      this.logger.error(
        `Job ${job.id} of ${job.queueName} waits: ${(error as Error)?.message}`,
      );
      return UNREADABLE_RECHECK_MS;
    }
  }

  private waitUnnamed(job: Job): number {
    const problem = `Job ${job.id} of ${job.queueName} does not say for which company it is`;
    if (Date.now() - job.timestamp < UNNAMED_FAILS_AFTER_MS) {
      this.logger.error(`${problem}, so it waits.`);
      return SUSPENDED_RECHECK_MS;
    }
    this.logger.error(`${problem}, so it fails.`);
    // Kept with the failed jobs, whatever its queue does with them.
    job.opts.removeOnFail = false;
    throw new UnrecoverableError('It does not say for which company it is.');
  }

  private async isSuspended(job: Job): Promise<boolean> {
    if (job.queueName === PLAID_QUEUE) {
      const { plaidItemId } = job.data;
      const item = await this.plaidItemModel.query().findOne({ plaidItemId });
      // Without its connection the job fails by itself, as it always did.
      if (!item) return false;
      const ids = await this.suspensions.findSuspendedIds([item.tenantId]);
      return ids.size > 0;
    }
    return this.suspensions.isOrganizationSuspended(
      String(job.data.organizationId),
    );
  }

  /**
   * When the job can't be moved, it must not run and must not count as failed
   * either: the caller still throws `DelayedError`, and BullMQ puts the job
   * back in the queue once its lock expires.
   */
  private async delay(job: Job, until: number, token?: string): Promise<void> {
    for (let i = 1; ; i++) {
      try {
        await job.moveToDelayed(until, token);
        return;
      } catch (error) {
        if (i === MOVE_TRIES) {
          this.logger.error(
            `Job ${job.id} of ${job.queueName} could not be delayed: ${(error as Error)?.message}`,
          );
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, MOVE_PAUSE_MS));
      }
    }
  }
}
