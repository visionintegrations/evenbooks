import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { TrackingCategoriesModule } from '@/modules/TrackingCategories/TrackingCategories.module';
import { ProfitLossSheetModule } from '@/modules/FinancialStatements/modules/ProfitLossSheet/ProfitLossSheet.module';
import { DimensionSettingsService } from './DimensionSettings.service';
import { DimensionLinesSubscriber } from './DimensionLines.subscriber';
import { ProfitLossByDimensionService } from './ProfitLossByDimension.service';
import {
  ClassesController,
  DimensionReportsController,
  DimensionSettingsController,
  LocationsController,
} from './Dimensions.controller';

/**
 * Evenbooks A2 (Class and Location dimensions): settings, lists, line
 * validation and P&L by Class/Location. Report filters live in
 * `reportDimensionScope.ts` (used by the ledger and document models).
 * See docs/evenbooks/design/a2-class-location.md.
 */
@Module({
  imports: [TenancyModule, TrackingCategoriesModule, ProfitLossSheetModule],
  controllers: [
    DimensionSettingsController,
    ClassesController,
    LocationsController,
    DimensionReportsController,
  ],
  providers: [
    DimensionSettingsService,
    DimensionLinesSubscriber,
    ProfitLossByDimensionService,
  ],
  exports: [DimensionSettingsService],
})
export class ObDimensionsModule {}
