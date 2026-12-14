import { Module, OnModuleInit } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { MailModule } from '@/modules/Mail/Mail.module';
import { ObSavedReport } from '@/modules/ob/Reports/models/ObSavedReport.model';
import { ObReportSchedule } from './models/ObReportSchedule.model';
import { ObReportScheduleRun } from './models/ObReportScheduleRun.model';
import { OB_REPORT_SCHEDULE_QUEUE } from './ReportSchedules.types';
import { ReportSchedulesService } from './ReportSchedules.service';
import { ReportScheduleRunner } from './ReportScheduleRunner.service';
import { ReportScheduleSettingsService } from './ReportScheduleSettings.service';
import { ReportScheduleClock } from './ReportScheduleClock.service';
import { ReportMailer } from './ReportMailer.service';
import { ReportRenderer } from './ReportRenderer.service';
import { ReportScheduleQueue } from './ReportScheduleQueue.service';
import { ReportScheduleScan } from './ReportScheduleScan.service';
import { ReportSchedulesProcessor } from './ReportSchedules.processor';
import { ReportSchedulesController } from './ReportSchedules.controller';
import { assertTestClockAllowed } from './testClock';

/**
 * Evenbooks M7.4e: saved reports emailed on a schedule (PDF / spreadsheet attachments, or in the body).
 * Recipients are limited to organization users and admin-allowed domains (Decision 2). Non-posting (AR1),
 * one email per schedule and date (AR7). See docs/evenbooks/design/m7-scheduled-reports.md.
 */
@Module({
  imports: [
    TenancyModule,
    SettingsModule,
    AuditLogsModule,
    MailModule,
    RegisterTenancyModel(ObReportSchedule),
    RegisterTenancyModel(ObReportScheduleRun),
    RegisterTenancyModel(ObSavedReport),
    BullModule.registerQueue({ name: OB_REPORT_SCHEDULE_QUEUE }),
  ],
  controllers: [ReportSchedulesController],
  providers: [
    InjectSystemModel(UserTenant),
    ReportSchedulesService,
    ReportScheduleRunner,
    ReportScheduleSettingsService,
    ReportScheduleClock,
    ReportMailer,
    ReportRenderer,
    ReportScheduleQueue,
    ReportScheduleScan,
    ReportSchedulesProcessor,
  ],
  exports: [ReportSchedulesService, ReportScheduleRunner],
})
export class ObReportSchedulesModule implements OnModuleInit {
  onModuleInit() {
    assertTestClockAllowed(process.env);
  }
}
