import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { ObTenantSuspension } from './models/ObTenantSuspension.model';
import { PublicCompanyService } from './PublicCompany.service';
import { TenantSuspensionService } from './TenantSuspension.service';

/** Evenbooks: companies suspended by the operator of the installation. */
@Module({
  imports: [ClsModule],
  providers: [
    InjectSystemModel(ObTenantSuspension),
    TenantSuspensionService,
    PublicCompanyService,
  ],
  exports: [TenantSuspensionService, PublicCompanyService],
})
export class ObTenantSuspensionModule {}
