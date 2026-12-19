import { Module } from '@nestjs/common';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { ObTenantSuspension } from './models/ObTenantSuspension.model';
import { TenantSuspensionService } from './TenantSuspension.service';

/** Evenbooks: companies suspended by the operator of the installation. */
@Module({
  providers: [InjectSystemModel(ObTenantSuspension), TenantSuspensionService],
  exports: [TenantSuspensionService],
})
export class ObTenantSuspensionModule {}
