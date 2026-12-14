import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { TrialBalanceSheetModule } from '@/modules/FinancialStatements/modules/TrialBalanceSheet/TrialBalanceSheet.module';
import { ProfitLossSheetModule } from '@/modules/FinancialStatements/modules/ProfitLossSheet/ProfitLossSheet.module';
import { BalanceSheetModule } from '@/modules/FinancialStatements/modules/BalanceSheet/BalanceSheet.module';
import { ARAgingSummaryModule } from '@/modules/FinancialStatements/modules/ARAgingSummary/ARAgingSummary.module';
import { APAgingSummaryModule } from '@/modules/FinancialStatements/modules/APAgingSummary/APAgingSummary.module';
import { ObIntegrationsModule } from '../Integrations/Integrations.module';
import { TieOutService } from './TieOut.service';
import { TieOutReportsService } from './TieOutReports.service';
import { ObTieOutController } from './TieOut.controller';

/**
 * Evenbooks M3: tie-out report against QuickBooks Online report exports.
 * See docs/evenbooks/design/m3-tie-out.md.
 */
@Module({
  imports: [
    TenancyModule,
    TrialBalanceSheetModule,
    ProfitLossSheetModule,
    BalanceSheetModule,
    ARAgingSummaryModule,
    APAgingSummaryModule,
    ObIntegrationsModule,
  ],
  controllers: [ObTieOutController],
  providers: [TieOutService, TieOutReportsService],
})
export class ObTieOutModule {}
