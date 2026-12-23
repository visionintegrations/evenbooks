import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { AuthModule } from '@/modules/Auth/Auth.module';
import { ObAppNameModule } from '@/modules/ob/AppName/AppName.module';
import { ObCompanyCreationModule } from '@/modules/ob/CompanyCreation/CompanyCreation.module';
import { ObFeedbackModule } from '@/modules/ob/Feedback/Feedback.module';
import { ObMailFailuresModule } from '@/modules/ob/MailFailures/MailFailures.module';
import { MailModule } from '@/modules/Mail/Mail.module';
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
import { SystemAppNameService } from './SystemAppName.service';
import { SystemCompanyCreationService } from './SystemCompanyCreation.service';
import { SystemCompanySuspensionService } from './SystemCompanySuspension.service';
import { SystemFeedbackService } from './SystemFeedback.service';
import { createTransport } from 'nodemailer';
import {
  MAIL_TEST_TRANSPORT_FACTORY,
  SystemMailService,
} from './SystemMail.service';
import { SystemMailTestLimiter } from './SystemMailTestLimiter.service';
import { SystemStatusService } from './SystemStatus.service';

/**
 * Evenbooks system admin: companies, status, the company creation switch,
 * suspending a company, feedback and mail, for the operator of the
 * installation. Off until it is configured. See
 * docs/evenbooks/SYSTEM_ADMIN.md.
 */
@Module({
  imports: [
    AuthModule,
    MailModule,
    ObAppNameModule,
    ObCompanyCreationModule,
    ObFeedbackModule,
    ObMailFailuresModule,
    ObTenantSuspensionModule,
  ],
  controllers: [SystemAdminController],
  providers: [
    InjectSystemModel(ObSystemAudit),
    InjectSystemModel(ObAuthEvent),
    SystemAdminAccessService,
    SystemAdminAuditService,
    SystemAdminGuard,
    SystemAdminWriteService,
    SystemCompaniesService,
    SystemAppNameService,
    SystemCompanyCreationService,
    SystemCompanySuspensionService,
    SystemFeedbackService,
    SystemMailService,
    { provide: MAIL_TEST_TRANSPORT_FACTORY, useValue: createTransport },
    SystemMailTestLimiter,
    SystemStatusService,
  ],
  // For ObSystemPeopleModule, whose routes are part of the same API.
  exports: [
    SystemAdminAccessService,
    SystemAdminAuditService,
    SystemAdminGuard,
    SystemAdminWriteService,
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
