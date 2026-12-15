import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { ObBillablesModule } from '@/modules/ob/Billables/Billables.module';
import { ObVehicle } from './models/ObVehicle.model';
import { ObTrip } from './models/ObTrip.model';
import { ObMileageRate } from './models/ObMileageRate.model';
import { MileageService } from './Mileage.service';
import { MileageUsageSubscriber } from './MileageUsage.subscriber';
import {
  ObMileageRatesController,
  ObMileageReportsController,
  ObMileageSettingsController,
  ObTripsController,
  ObVehiclesController,
} from './Mileage.controller';

const models = [
  RegisterTenancyModel(ObVehicle),
  RegisterTenancyModel(ObTrip),
  RegisterTenancyModel(ObMileageRate),
];

/**
 * Evenbooks M7-3d-a: vehicles, trips, standard mileage rates and the mileage deduction
 * report. Trips post nothing; a billable trip becomes an M7-3b charge (3d-c). See docs/evenbooks/design/m7-po-1099-mileage.md.
 */
@Module({
  imports: [TenancyModule, ObBillablesModule, ...models],
  controllers: [
    ObVehiclesController,
    ObTripsController,
    ObMileageRatesController,
    ObMileageSettingsController,
    ObMileageReportsController,
  ],
  providers: [MileageService, MileageUsageSubscriber],
  exports: [...models, MileageService],
})
export class ObMileageModule {}
