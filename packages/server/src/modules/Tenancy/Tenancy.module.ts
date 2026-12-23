import { Module } from '@nestjs/common';
import { EnsureTenantIsInitializedGuard } from './EnsureTenantIsInitialized.guard';
import { TenancyGlobalGuard } from './TenancyGlobal.guard';
import { EnsureTenantIsSeededGuard } from './EnsureTenantIsSeeded.guards';
import { APP_GUARD } from '@nestjs/core';
import { TenancyContext } from './TenancyContext.service';
import { TenancyInitializeModelsGuard } from './TenancyInitializeModels.guard';
import { ObTenantSuspensionModule } from '@/modules/ob/TenantSuspension/TenantSuspension.module';
import { TenantSuspensionGuard } from '@/modules/ob/TenantSuspension/TenantSuspension.guard';
import { ObMemberAccessModule } from '@/modules/ob/MemberAccess/MemberAccess.module';
import { MemberAccessGuard } from '@/modules/ob/MemberAccess/MemberAccess.guard';

@Module({
  imports: [ObTenantSuspensionModule, ObMemberAccessModule],
  exports: [TenancyContext],
  providers: [
    TenancyContext,
    {
      provide: APP_GUARD,
      useClass: TenancyGlobalGuard,
    },
    // Evenbooks: after the membership check above.
    {
      provide: APP_GUARD,
      useClass: TenantSuspensionGuard,
    },
    {
      provide: APP_GUARD,
      useClass: MemberAccessGuard,
    },
    {
      provide: APP_GUARD,
      useClass: EnsureTenantIsInitializedGuard,
    },
    {
      provide: APP_GUARD,
      useClass: EnsureTenantIsSeededGuard,
    },
    {
      provide: APP_GUARD,
      useClass: TenancyInitializeModelsGuard,
    },
  ],
})
export class TenancyModule {}
