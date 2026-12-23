import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  SystemAdminAction,
  SystemAdminGuard,
  SystemAdminWriteRoute,
} from '@/modules/ob/SystemAdmin/SystemAdmin.guard';
import { SystemAdminAccessService } from '@/modules/ob/SystemAdmin/SystemAdminAccess.service';
import { TenantAgnosticRoute } from '@/modules/Tenancy/TenancyGlobal.guard';
import { SystemMembershipsService } from './SystemMemberships.service';
import { SystemPeopleService } from './SystemPeople.service';
import { SystemPeopleWritesService } from './SystemPeopleWrites.service';

/**
 * Evenbooks system admin: the people of the installation, across companies. See
 * docs/evenbooks/SYSTEM_ADMIN.md. Bodies have no type to validate against: the
 * service checks them, so a refused change is recorded.
 */
@Controller('ob/system')
@ApiExcludeController()
@TenantAgnosticRoute()
@UseGuards(SystemAdminGuard)
export class SystemPeopleController {
  constructor(
    private readonly people: SystemPeopleService,
    private readonly writes: SystemPeopleWritesService,
    private readonly memberships: SystemMembershipsService,
    private readonly access: SystemAdminAccessService,
  ) {}

  @Get('people')
  @Header('Cache-Control', 'no-store')
  @SystemAdminAction('people.list')
  async getPeople() {
    return { people: await this.people.list() };
  }

  @Get('companies/:id/roles')
  @Header('Cache-Control', 'no-store')
  @SystemAdminAction('companies.roles')
  async getRoles(@Param('id') companyId: string) {
    return { roles: await this.people.roles(companyId) };
  }

  @Put('people/:id/deactivate')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  deactivate(
    @Req() req: Request,
    @Param('id') personId: string,
    @Body() body: unknown,
  ) {
    return this.writes.deactivate(this.access.getActor(req)!, personId, body);
  }

  @Put('people/:id/activate')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  activate(
    @Req() req: Request,
    @Param('id') personId: string,
    @Body() body: unknown,
  ) {
    return this.writes.activate(this.access.getActor(req)!, personId, body);
  }

  @Post('people/:id/companies')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  addToCompany(
    @Req() req: Request,
    @Param('id') personId: string,
    @Body() body: unknown,
  ) {
    const actor = this.access.getActor(req)!;
    return this.memberships.add(actor, personId, body);
  }

  @Put('people/:id/companies/:companyId')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  changeRole(
    @Req() req: Request,
    @Param('id') personId: string,
    @Param('companyId') companyId: string,
    @Body() body: unknown,
  ) {
    const actor = this.access.getActor(req)!;
    return this.memberships.changeRole(actor, personId, companyId, body);
  }

  @Put('people/:id/companies/:companyId/remove')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  removeFromCompany(
    @Req() req: Request,
    @Param('id') personId: string,
    @Param('companyId') companyId: string,
    @Body() body: unknown,
  ) {
    const actor = this.access.getActor(req)!;
    return this.memberships.remove(actor, personId, companyId, body);
  }

  @Put('people/:id/default-company')
  @Header('Cache-Control', 'no-store')
  @SystemAdminWriteRoute()
  setDefaultCompany(
    @Req() req: Request,
    @Param('id') personId: string,
    @Body() body: unknown,
  ) {
    const actor = this.access.getActor(req)!;
    return this.writes.setDefaultCompany(actor, personId, body);
  }
}
