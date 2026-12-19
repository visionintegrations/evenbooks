import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { HeldWebhooksService } from './HeldWebhooks.service';
import { ObHeldWebhook } from './models/ObHeldWebhook.model';
import { ObTenantSuspension } from './models/ObTenantSuspension.model';
import { PublicCompanyService } from './PublicCompany.service';
import { TenantSuspensionService } from './TenantSuspension.service';

/** Evenbooks: companies suspended by the operator of the installation. */
@Module({
  imports: [ClsModule],
  providers: [
    InjectSystemModel(ObTenantSuspension),
    InjectSystemModel(ObHeldWebhook),
    TenantSuspensionService,
    PublicCompanyService,
    HeldWebhooksService,
  ],
  exports: [TenantSuspensionService, PublicCompanyService, HeldWebhooksService],
})
export class ObTenantSuspensionModule {}
