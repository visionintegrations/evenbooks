import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Scope } from '@nestjs/common';
import { Job } from 'bullmq';
import { ClsService, UseCls } from 'nestjs-cls';
import {
  OB_REPORT_SCHEDULE_QUEUE,
  OB_REPORT_SCHEDULE_SCAN_JOB,
  OB_REPORT_SCHEDULE_TENANT_JOB,
  ObReportScheduleTenantJobPayload,
} from './ReportSchedules.types';
import { ReportScheduleScan } from './ReportScheduleScan.service';
import { ReportScheduleRunner } from './ReportScheduleRunner.service';

/** Evenbooks M7.4e: runs the scan and the per-tenant due-schedule jobs. */
@Processor({ name: OB_REPORT_SCHEDULE_QUEUE, scope: Scope.REQUEST })
export class ReportSchedulesProcessor extends WorkerHost {
  private readonly logger = new Logger(ReportSchedulesProcessor.name);

  constructor(
    private readonly cls: ClsService,
    private readonly scan: ReportScheduleScan,
    private readonly runner: ReportScheduleRunner,
  ) {
    super();
  }

  @UseCls()
  async process(job: Job): Promise<void> {
    if (job.name === OB_REPORT_SCHEDULE_SCAN_JOB) {
      await this.scan.scan();
      return;
    }
    if (job.name === OB_REPORT_SCHEDULE_TENANT_JOB) {
      // Never trust a user id from the job: run as the active owner.
      const { organizationId } = job.data as ObReportScheduleTenantJobPayload;
      const ownerId = await this.scan.ownerUserId(organizationId);
      if (!ownerId) return;
      this.cls.set('organizationId', organizationId);
      this.cls.set('userId', ownerId);
      await this.runner.runDue();
    }
  }
}
