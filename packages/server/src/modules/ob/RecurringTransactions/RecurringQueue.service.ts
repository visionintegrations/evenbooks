import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import {
  OB_RECURRING_QUEUE,
  OB_RECURRING_SCAN_JOB,
  OB_RECURRING_TENANT_JOB,
  ObRecurringTenantJobPayload,
} from './RecurringTransactions.types';

/**
 * Evenbooks B4: the scheduler queue, following the recurring invoices pattern: a repeatable scan every
 * 10 minutes (BullMQ deduplicates it across instances) enqueues one job per tenant; the tenant job id is
 * bucketed per minute so overlapping scans and on-save triggers collapse.
 */
@Injectable()
export class RecurringQueue implements OnApplicationBootstrap {
  private readonly logger = new Logger(RecurringQueue.name);

  constructor(
    @InjectQueue(OB_RECURRING_QUEUE) private readonly queue: Queue,
    private readonly cls: ClsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queue.add(
        OB_RECURRING_SCAN_JOB,
        {},
        {
          repeat: { pattern: '*/10 * * * *' },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (error) {
      this.logger.error(
        'Failed to register the recurring transactions scan job',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async enqueueTenant(payload: ObRecurringTenantJobPayload): Promise<void> {
    const bucket = Math.floor(Date.now() / 60000);
    await this.queue.add(OB_RECURRING_TENANT_JOB, payload, {
      jobId: `ob-recurring-${payload.organizationId}-${bucket}`,
      removeOnComplete: true,
      removeOnFail: true,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    });
  }

  /**
   * Enqueues the current request's tenant (after a save that made something due). The request user is
   * not passed on: the job runs as the owner, and each template posts as its creator.
   */
  async enqueueCurrentTenant(): Promise<void> {
    const organizationId = this.cls.get<string>('organizationId');
    if (!organizationId) return;
    try {
      await this.enqueueTenant({ organizationId });
    } catch (error) {
      // The 10-minute scan still picks it up.
      this.logger.warn(`Could not enqueue recurring run: ${String(error)}`);
    }
  }
}
