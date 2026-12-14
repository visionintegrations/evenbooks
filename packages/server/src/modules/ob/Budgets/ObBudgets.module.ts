import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { FinancialSheetCommonModule } from '@/modules/FinancialStatements/common/FinancialSheetCommon.module';
import { FeaturesModule } from '@/modules/Features/Features.module';
import { BudgetsModule } from '@/modules/Budgets/Budgets.module';
import { BudgetsFeatureGuard } from '@/modules/Budgets/BudgetsFeatureGuard';
import { ObDimensionsModule } from '../Dimensions/Dimensions.module';
import { LedgerRowsReader } from '../Reports/LedgerRowsReader.service';
import { ObBudgetLine } from './models/ObBudgetLine.model';
import { ObBudgetSetting } from './models/ObBudgetSetting.model';
import { ObBudgetsService } from './ObBudgets.service';
import { ObBudgetReportsService } from './ObBudgetReports.service';
import {
  ObBudgetReportsController,
  ObBudgetsController,
} from './ObBudgets.controller';

/**
 * Evenbooks M7.4c: budgets UI engine (interval, subdivision by class /
 * location / customer, grid, copy, pre-fill) and the Budget overview /
 * Budget vs. actuals reports. See docs/evenbooks/design/m7-4c-budgets.md.
 */
@Module({
  imports: [
    TenancyModule,
    FeaturesModule,
    BudgetsModule,
    ObDimensionsModule,
    FinancialSheetCommonModule,
    RegisterTenancyModel(ObBudgetSetting),
    RegisterTenancyModel(ObBudgetLine),
  ],
  controllers: [ObBudgetsController, ObBudgetReportsController],
  providers: [
    LedgerRowsReader,
    ObBudgetsService,
    ObBudgetReportsService,
    BudgetsFeatureGuard,
  ],
})
export class ObBudgetsModule {}
