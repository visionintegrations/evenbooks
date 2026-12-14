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

/**
 * Evenbooks C3: standard reports the engine lacks (transaction detail/list,
 * P&L by Customer, open documents, contact summaries, document lists), the
 * drill-down target, and saved report customisations.
 * See docs/evenbooks/design/c3-reports.md.
 */
@Module({
  imports: [
    TenancyModule,
    RegisterTenancyModel(ObSavedReport),
    FinancialSheetCommonModule,
  ],
  controllers: [ObReportsController, SavedReportsController],
  providers: [LedgerRowsReader, ObReportsService, SavedReportsService],
  exports: [LedgerRowsReader, ObReportsService],
})
export class ObReportsModule {}
