import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { AuthModule } from '@/modules/Auth/Auth.module';
import { ObAuthEvent } from '@/modules/ob/Security/models/ObAuthEvent.model';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { ObSystemAudit } from './models/ObSystemAudit.model';
import { SystemAdminController } from './SystemAdmin.controller';
import { SystemAdminGuard } from './SystemAdmin.guard';
import { SystemAdminMiddleware } from './SystemAdmin.middleware';
import { SystemAdminAccessService } from './SystemAdminAccess.service';
import { SystemAdminAuditService } from './SystemAdminAudit.service';
import { SystemCompaniesService } from './SystemCompanies.service';
import { SystemStatusService } from './SystemStatus.service';

/**
 * Evenbooks system admin, slice 1: read-only companies and status for the
 * operator of the installation. Off until it is configured. See
 * docs/evenbooks/SYSTEM_ADMIN.md.
 */
@Module({
  imports: [AuthModule],
  controllers: [SystemAdminController],
  providers: [
    InjectSystemModel(ObSystemAudit),
    InjectSystemModel(ObAuthEvent),
    SystemAdminAccessService,
    SystemAdminAuditService,
    SystemAdminGuard,
    SystemCompaniesService,
    SystemStatusService,
  ],
})
export class ObSystemAdminModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(SystemAdminMiddleware)
      .forRoutes(
        { path: 'ob/system', method: RequestMethod.ALL },
        { path: 'ob/system/(.*)', method: RequestMethod.ALL },
      );
  }
}
