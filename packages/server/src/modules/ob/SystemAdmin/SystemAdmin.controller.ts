import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Put,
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
import { SystemCompanyCreationService } from './SystemCompanyCreation.service';
import { SystemCompanySuspensionService } from './SystemCompanySuspension.service';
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
    private readonly companySuspension: SystemCompanySuspensionService,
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
}
