import { Inject, Injectable, Logger } from '@nestjs/common';
import { DelayedError, Job } from 'bullmq';
import { SystemPlaidItem } from '@/modules/BankingPlaid/models/SystemPlaidItem';
import { TenantSuspensionService } from '../TenantSuspension.service';
import { TenantAwareWorker } from './TenantAwareWorker';
import { isNotHeld, PLAID_QUEUE } from './tenantJobs';

/** How soon a waiting job looks again. */
export const SUSPENDED_RECHECK_MS = 5 * 60 * 1000;
export const UNREADABLE_RECHECK_MS = 30 * 1000;

const MOVE_TRIES = 3;
const MOVE_PAUSE_MS = 200;

/**
 * Holds the jobs of a suspended company. `TenantAwareWorker` asks before every
 * job: one that has to wait goes back to the queue as a delayed job, which
 * uses up none of its attempts, and looks again later.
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

  /** Returns when the job may run. Otherwise delays it and throws `DelayedError`. */
  async pass(job: Job, token?: string): Promise<void> {
    const wait = await this.waitFor(job);
    if (!wait) return;
    await this.delay(job, Date.now() + wait, token);
    throw new DelayedError();
  }

  private async waitFor(job: Job): Promise<number> {
    if (isNotHeld(job)) return 0;
    try {
      return (await this.isSuspended(job)) ? SUSPENDED_RECHECK_MS : 0;
    } catch (error) {
      this.logger.error(
        `Job ${job.id} of ${job.queueName} waits: ${(error as Error)?.message}`,
      );
      return UNREADABLE_RECHECK_MS;
    }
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
    const organizationId = job.data?.organizationId;
    if (!organizationId) throw new Error('it does not say for which company');
    return this.suspensions.isOrganizationSuspended(String(organizationId));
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
