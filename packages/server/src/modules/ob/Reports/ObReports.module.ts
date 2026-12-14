import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { FinancialSheetCommonModule } from '@/modules/FinancialStatements/common/FinancialSheetCommon.module';
import { ObSavedReport } from './models/ObSavedReport.model';
import { LedgerRowsReader } from './LedgerRowsReader.service';
import { ObReportsService } from './ObReports.service';
import { SavedReportsService } from './SavedReports.service';
import {
  ObReportsController,
  SavedReportsController,
} from './ObReports.controller';
import { ObDimensionsModule } from '../Dimensions/Dimensions.module';
import { ObCustomField } from '../CustomFields/models/ObCustomField.model';
import { ObCustomFieldTarget } from '../CustomFields/models/ObCustomFieldTarget.model';
import { ObCustomFieldValue } from '../CustomFields/models/ObCustomFieldValue.model';
import { ObReportGroup } from './builder/models/ObReportGroup.model';
import { ReportBuilderService } from './builder/ReportBuilder.service';
import { ReportGroupsService } from './builder/ReportGroups.service';
import {
  ReportBuilderController,
  ReportGroupsController,
} from './builder/ReportBuilder.controller';

/**
 * Evenbooks C3: standard reports the engine lacks (transaction detail/list,
 * P&L by Customer, open documents, contact summaries, document lists), the
 * drill-down target, and saved report customisations. M7.4d adds the custom
 * report builder and report groups (builder/, design/m7-report-builder.md).
 * See docs/evenbooks/design/c3-reports.md.
 */
@Module({
  imports: [
    TenancyModule,
    RegisterTenancyModel(ObSavedReport),
    FinancialSheetCommonModule,
    ObDimensionsModule,
    RegisterTenancyModel(ObReportGroup),
    RegisterTenancyModel(ObCustomField),
    RegisterTenancyModel(ObCustomFieldTarget),
    RegisterTenancyModel(ObCustomFieldValue),
  ],
  controllers: [
    ObReportsController,
    SavedReportsController,
    ReportBuilderController,
    ReportGroupsController,
  ],
  providers: [
    LedgerRowsReader,
    ObReportsService,
    SavedReportsService,
    ReportBuilderService,
    ReportGroupsService,
  ],
  exports: [LedgerRowsReader, ObReportsService, ReportBuilderService],
})
export class ObReportsModule {}
