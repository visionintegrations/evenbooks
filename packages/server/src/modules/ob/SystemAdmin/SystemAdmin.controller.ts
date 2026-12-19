import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { TenantAgnosticRoute } from '@/modules/Tenancy/TenancyGlobal.guard';
import {
  SystemAdminAction,
  SystemAdminGuard,
  SystemAdminWriteRoute,
} from './SystemAdmin.guard';
import { SystemAdminAccessService } from './SystemAdminAccess.service';
import { SystemCompaniesService } from './SystemCompanies.service';
import { SystemAppNameService } from './SystemAppName.service';
import { SystemCompanyCreationService } from './SystemCompanyCreation.service';
import { SystemCompanySuspensionService } from './SystemCompanySuspension.service';
import { SystemFeedbackService } from './SystemFeedback.service';
import { SystemMailService } from './SystemMail.service';
import { SystemStatusService } from './SystemStatus.service';

/**
 * Evenbooks system admin: the operator's view and switches of the installation.
 * Never returns anything from a company's books. See
 * docs/evenbooks/SYSTEM_ADMIN.md.
 */
@Controller('ob/system')
@ApiExcludeController()
@TenantAgnosticRoute()
@UseGuards(SystemAdminGuard)
export class SystemAdminController {
  constructor(
    private readonly companies: SystemCompaniesService,
    private readonly status: SystemStatusService,
    private readonly companyCreation: SystemCompanyCreationService,
    private readonly appName: SystemAppNameService,
    private readonly companySuspension: SystemCompanySuspensionService,
    private readonly feedback: SystemFeedbackService,
    private readonly mail: SystemMailService,
    private readonly access: SystemAdminAccessService,
  ) {}

  @Get('companies')
  @Header('Cache-Control', 'no-store')
  @SystemAdminAction('companies.list')
  async getCompanies() {
    return { companies: await this.companies.list() };
  }

  @Get('status')
  @Header('Cache-Control', 'no-store')
  @SystemAdminAction('status.view')
  getStatus() {
    return this.status.get();
  }

  @Get('company-creation')
  @Header('Cache-Control', 'no-store')
  @SystemAdminAction('company_creation.view')
  getCompanyCreation() {
    return this.companyCreation.get();
  }

  // The body has no type to validate against: the service checks it, so a
  // refused change is recorded.
  @Put('company-creation')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  setCompanyCreation(@Req() req: Request, @Body() body: unknown) {
    return this.companyCreation.set(this.access.getActor(req)!, body);
  }

  @Get('app-name')
  @Header('Cache-Control', 'no-store')
  @SystemAdminAction('app_name.view')
  getAppName() {
    return this.appName.get();
  }

  // Checked by the service, like the company creation switch.
  @Put('app-name')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  setAppName(@Req() req: Request, @Body() body: unknown) {
    return this.appName.set(this.access.getActor(req)!, body);
  }

  @Put('companies/:id/suspend')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  suspendCompany(
    @Req() req: Request,
    @Param('id') companyId: string,
    @Body() body: unknown,
  ) {
    const organizationId = req.headers['organization-id'];
    return this.companySuspension.suspend(this.access.getActor(req)!, {
      companyId,
      organizationId,
      body,
    });
  }

  @Put('companies/:id/reactivate')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  reactivateCompany(
    @Req() req: Request,
    @Param('id') companyId: string,
    @Body() body: unknown,
  ) {
    const organizationId = req.headers['organization-id'];
    return this.companySuspension.reactivate(this.access.getActor(req)!, {
      companyId,
      organizationId,
      body,
    });
  }

  @Get('feedback')
  @Header('Cache-Control', 'no-store')
  @SystemAdminAction('feedback.list')
  getFeedback(@Query() query: Record<string, unknown>) {
    return this.feedback.list(query);
  }

  @Post('feedback/:id/resend')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  resendFeedback(
    @Req() req: Request,
    @Param('id') feedbackId: string,
    @Body() body: unknown,
  ) {
    return this.feedback.resend(this.access.getActor(req)!, feedbackId, body);
  }

  @Get('mail')
  @Header('Cache-Control', 'no-store')
  @SystemAdminAction('mail.view')
  getMail() {
    return this.mail.get();
  }

  // Takes no recipient: the message goes to the admin's own address only.
  @Post('mail/test')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  sendTestMail(@Req() req: Request) {
    return this.mail.sendTest(this.access.getActor(req)!);
  }
}
