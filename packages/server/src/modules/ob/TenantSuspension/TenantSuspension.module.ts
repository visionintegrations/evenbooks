import { Global, Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { SystemPlaidItem } from '@/modules/BankingPlaid/models/SystemPlaidItem';
import { TenantJobGate } from './jobs/TenantJobGate.service';
import { HeldWebhooksService } from './HeldWebhooks.service';
import { ObHeldWebhook } from './models/ObHeldWebhook.model';
import { ObTenantSuspension } from './models/ObTenantSuspension.model';
import { PublicCompanyService } from './PublicCompany.service';
import { TenantSuspensionService } from './TenantSuspension.service';

/**
 * Evenbooks: companies suspended by the operator of the installation. Global,
 * so every scheduled scan can skip them.
 */
@Global()
@Module({
  imports: [ClsModule],
  providers: [
    InjectSystemModel(ObTenantSuspension),
    InjectSystemModel(SystemPlaidItem),
    InjectSystemModel(ObHeldWebhook),
    TenantSuspensionService,
    TenantJobGate,
    PublicCompanyService,
    HeldWebhooksService,
  ],
  exports: [TenantSuspensionService, PublicCompanyService, HeldWebhooksService],
})
export class ObTenantSuspensionModule {}
