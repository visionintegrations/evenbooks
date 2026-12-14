import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { ObProjectsModule } from '../Projects/Projects.module';
import { TimeActivitiesService } from './TimeActivities.service';
import { TimeBillingService } from './TimeBilling.service';
import { TimeInvoiceLinkSubscriber } from './TimeInvoiceLink.subscriber';
import {
  ObTimeActivitiesController,
  ObTimesheetsController,
} from './Time.controller';

/**
 * Evenbooks M7.2: time activities, weekly timesheets and billable time on invoices
 * (through the B3 invoice wrapper's `time_activity_ids`).
 * See docs/evenbooks/design/m7-projects-time.md.
 */
@Module({
  imports: [TenancyModule, ObProjectsModule],
  controllers: [ObTimeActivitiesController, ObTimesheetsController],
  providers: [
    TimeActivitiesService,
    TimeBillingService,
    TimeInvoiceLinkSubscriber,
  ],
  exports: [TimeBillingService],
})
export class ObTimeModule {}
