import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Scope } from '@nestjs/common';
import { Job } from 'bullmq';
import { ClsService, UseCls } from 'nestjs-cls';
import {
  OB_RECURRING_QUEUE,
  OB_RECURRING_SCAN_JOB,
  OB_RECURRING_TENANT_JOB,
  ObRecurringTenantJobPayload,
} from './RecurringTransactions.types';
import { RecurringScan } from './RecurringScan.service';
import { RecurringGenerator } from './RecurringGenerator.service';

/** Evenbooks B4: runs the scan and the per-tenant generation jobs. */
@Processor({ name: OB_RECURRING_QUEUE, scope: Scope.REQUEST })
export class RecurringTransactionsProcessor extends WorkerHost {
  private readonly logger = new Logger(RecurringTransactionsProcessor.name);

  constructor(
    private readonly cls: ClsService,
    private readonly scan: RecurringScan,
    private readonly generator: RecurringGenerator,
  ) {
    super();
  }

  @UseCls()
  async process(job: Job): Promise<void> {
    if (job.name === OB_RECURRING_SCAN_JOB) {
      await this.scan.scan();
      return;
    }
    if (job.name === OB_RECURRING_TENANT_JOB) {
      // Never trust a user id from the job: run as the active owner; each template then posts as its
      // creator once the creator gate passes (see RecurringGenerator.generateDue).
      const { organizationId } = job.data as ObRecurringTenantJobPayload;
      const ownerId = await this.scan.ownerUserId(organizationId);
      if (!ownerId) {
        this.logger.warn(
          `Skipping recurring transactions for ${organizationId}: no active owner.`,
        );
        return;
      }
      this.cls.set('organizationId', organizationId);
      this.cls.set('userId', ownerId);
      await this.generator.generateDue();
    }
  }
}
