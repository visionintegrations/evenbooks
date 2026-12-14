import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  OB_REPORT_SCHEDULE_QUEUE,
  OB_REPORT_SCHEDULE_SCAN_JOB,
  OB_REPORT_SCHEDULE_TENANT_JOB,
  ObReportScheduleTenantJobPayload,
} from './ReportSchedules.types';

/**
 * Evenbooks M7.4e: the B4 scheduler pattern. A repeatable scan every 10 minutes (BullMQ deduplicates it across
 * instances) enqueues one job per tenant; the tenant job id is bucketed per minute so overlapping scans
 * collapse. The run claim, not the queue, is what guarantees one email per date.
 */
@Injectable()
export class ReportScheduleQueue implements OnApplicationBootstrap {
  private readonly logger = new Logger(ReportScheduleQueue.name);

  constructor(
    @InjectQueue(OB_REPORT_SCHEDULE_QUEUE) private readonly queue: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queue.add(
        OB_REPORT_SCHEDULE_SCAN_JOB,
        {},
        {
          repeat: { pattern: '*/10 * * * *' },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (error) {
      this.logger.error(
        'Failed to register the report schedules scan job',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async enqueueTenant(
    payload: ObReportScheduleTenantJobPayload,
  ): Promise<void> {
    const bucket = Math.floor(Date.now() / 60000);
    await this.queue.add(OB_REPORT_SCHEDULE_TENANT_JOB, payload, {
      jobId: `ob-report-schedules-${payload.organizationId}-${bucket}`,
      removeOnComplete: true,
      removeOnFail: true,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    });
  }
}
