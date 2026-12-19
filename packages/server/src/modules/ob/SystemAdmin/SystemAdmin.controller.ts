import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { TenantAgnosticRoute } from '@/modules/Tenancy/TenancyGlobal.guard';
import { SystemAdminAction, SystemAdminGuard } from './SystemAdmin.guard';
import { SystemCompaniesService } from './SystemCompanies.service';
import { SystemStatusService } from './SystemStatus.service';

/**
 * Evenbooks system admin: the operator's read-only view of the installation.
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
}
