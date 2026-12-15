import { Module } from '@nestjs/common';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { AuthModule } from '@/modules/Auth/Auth.module';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { ObAuthEvent } from './models/ObAuthEvent.model';
import { AuthEventsService } from './AuthEvents.service';
import { ObSecuritySubscriber } from './Security.subscriber';
import { AdminTwoFactorResetService } from './AdminTwoFactorReset.service';
import { SecurityQueriesService } from './SecurityQueries.service';
import { EncryptionKeyCheckService } from './EncryptionKeyCheck.service';
import {
  ObSecurityAdminController,
  ObSessionsController,
} from './Security.controller';

/**
 * Evenbooks M8a: sign-in security on top of the engine's two-step
 * verification: session revocation, admin reset, auth events and the
 * production key check. See docs/evenbooks/design/m8-security-mfa.md.
 */
@Module({
  imports: [AuthModule, TenancyModule],
  controllers: [ObSecurityAdminController, ObSessionsController],
  providers: [
    InjectSystemModel(ObAuthEvent),
    InjectSystemModel(ApiKeyModel),
    AuthEventsService,
    ObSecuritySubscriber,
    AdminTwoFactorResetService,
    SecurityQueriesService,
    EncryptionKeyCheckService,
  ],
  exports: [AuthEventsService],
})
export class ObSecurityModule {}
