import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { AuthModule } from '@/modules/Auth/Auth.module';
import { ObCompanyCreationModule } from '@/modules/ob/CompanyCreation/CompanyCreation.module';
import { ObAuthEvent } from '@/modules/ob/Security/models/ObAuthEvent.model';
import { ObTenantSuspensionModule } from '@/modules/ob/TenantSuspension/TenantSuspension.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { ObSystemAudit } from './models/ObSystemAudit.model';
import { SystemAdminController } from './SystemAdmin.controller';
import { SystemAdminGuard } from './SystemAdmin.guard';
import { SystemAdminMiddleware } from './SystemAdmin.middleware';
import { SystemAdminAccessService } from './SystemAdminAccess.service';
import { SystemAdminAuditService } from './SystemAdminAudit.service';
import { SystemAdminWriteService } from './SystemAdminWrite.service';
import { SystemCompaniesService } from './SystemCompanies.service';
import { SystemCompanyCreationService } from './SystemCompanyCreation.service';
import { SystemCompanySuspensionService } from './SystemCompanySuspension.service';
import { SystemStatusService } from './SystemStatus.service';

/**
 * Evenbooks system admin: companies, status, the company creation switch
 * and suspending a company, for the operator of the installation. Off until it is configured. See
 * docs/evenbooks/SYSTEM_ADMIN.md.
 */
@Module({
  imports: [AuthModule, ObCompanyCreationModule, ObTenantSuspensionModule],
  controllers: [SystemAdminController],
  providers: [
    InjectSystemModel(ObSystemAudit),
    InjectSystemModel(ObAuthEvent),
    SystemAdminAccessService,
    SystemAdminAuditService,
    SystemAdminGuard,
    SystemAdminWriteService,
    SystemCompaniesService,
    SystemCompanyCreationService,
    SystemCompanySuspensionService,
    SystemStatusService,
  ],
})
export class ObSystemAdminModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(SystemAdminMiddleware)
      .forRoutes(
        { path: 'ob/system', method: RequestMethod.ALL },
        { path: 'ob/system/*', method: RequestMethod.ALL },
      );
  }
}
