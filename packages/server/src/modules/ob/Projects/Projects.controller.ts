import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { Ability } from '@casl/ability';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import {
  RequirePermission,
  RequirePermissions,
} from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { ObReportsService } from '../Reports/ObReports.service';
import { ProjectsService } from './Projects.service';
import { EmployeesService } from './Employees.service';
import { ProjectReportsService } from './ProjectReports.service';
import {
  ObProjectAction as A,
  ObProjectSubject as S,
  canManageEmployees,
  canViewCosts,
} from './projects.abilities';
import {
  CostRatesDto,
  EmployeeDto,
  EmployeesQueryDto,
  PeriodQueryDto,
  ProfitabilityQueryDto,
  ProjectDto,
  ProjectSettingsDto,
  ProjectStatusDto,
  ProjectsQueryDto,
  TimeReportQueryDto,
} from './dtos/Projects.dto';
import { WORKER_TYPES } from '../Time/time.utils';

type AbilityRequest = Request & { ability?: Ability };

const workerTypeOf = (v: string) => {
  if (!(WORKER_TYPES as string[]).includes(v)) {
    throw new BadRequestException('worker_type must be employee or vendor');
  }
  return v;
};

/** Evenbooks M7.2: projects (non-posting records that tag transactions). */
@Controller('ob/projects')
@ApiTags('Evenbooks - Projects and time')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly reports: ProjectReportsService,
    private readonly obReports: ObReportsService,
  ) {}

  @Get('settings')
  @RequirePermission(A.View, S.Project)
  @ApiOperation({
    operationId: 'getObProjectSettings',
    summary: 'Projects and time tracking settings.',
  })
  getSettings() {
    return this.projects.getSettings();
  }

  @Put('settings')
  @RequirePermission('manage-accounting-settings', 'Preferences')
  @ApiOperation({
    operationId: 'editObProjectSettings',
    summary: 'Edit projects and time tracking settings.',
  })
  editSettings(@Body() dto: ProjectSettingsDto) {
    return this.projects.editSettings(dto);
  }

  @Get()
  @RequirePermission(A.View, S.Project)
  @ApiOperation({ operationId: 'listObProjects', summary: 'List projects.' })
  getList(@Query() q: ProjectsQueryDto) {
    return this.projects.getList(q);
  }

  @Post()
  @RequirePermission(A.Create, S.Project)
  @ApiOperation({
    operationId: 'createObProject',
    summary: 'Create a project for a customer.',
  })
  create(@Body() dto: ProjectDto) {
    return this.projects.create(dto);
  }

  @Get(':id')
  @RequirePermission(A.View, S.Project)
  @ApiOperation({ operationId: 'getObProject', summary: 'A project.' })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.projects.getOne(id);
  }

  @Put(':id')
  @RequirePermission(A.Edit, S.Project)
  @ApiOperation({ operationId: 'editObProject', summary: 'Edit a project.' })
  edit(@Param('id', ParseIntPipe) id: number, @Body() dto: ProjectDto) {
    return this.projects.edit(id, dto);
  }

  @Delete(':id')
  @RequirePermission(A.Delete, S.Project)
  @ApiOperation({
    operationId: 'deleteObProject',
    summary: 'Delete a project with no transactions or time.',
  })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.projects.delete(id);
  }

  @Post(':id/status')
  @RequirePermission(A.Edit, S.Project)
  @ApiOperation({
    operationId: 'setObProjectStatus',
    summary: 'Set a project In progress, Completed or Canceled.',
  })
  setStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ProjectStatusDto,
  ) {
    return this.projects.setStatus(id, dto.status);
  }

  @Get(':id/summary')
  @RequirePermission(A.View, S.Project)
  @ApiOperation({
    operationId: 'getObProjectSummary',
    summary:
      'Income, costs in books, labor cost (not posted), profit, unbilled time and hours.',
  })
  summary(
    @Param('id', ParseIntPipe) id: number,
    @Query() q: PeriodQueryDto,
    @Req() req: AbilityRequest,
  ) {
    return this.reports.summary(id, q, canViewCosts(req.ability));
  }

  @Get(':id/transactions')
  @RequirePermissions(
    { ability: A.View, subject: S.Project },
    { ability: 'read-general-ledger', subject: 'Report' },
  )
  @ApiOperation({
    operationId: 'getObProjectTransactions',
    summary: 'Ledger lines tagged with the project.',
  })
  async transactions(
    @Param('id', ParseIntPipe) id: number,
    @Query() q: PeriodQueryDto,
  ) {
    await this.projects.findOrFail(id);
    return this.obReports.transactions({
      ...q,
      projectIds: [id],
      groupBy: 'none',
      layout: 'transactions',
    } as any);
  }
}

/** Evenbooks M7.2: employees (Team hub) and labor cost rates. */
@Controller('ob')
@ApiTags('Evenbooks - Projects and time')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObEmployeesController {
  constructor(private readonly employees: EmployeesService) {}

  @Get('employees')
  @RequirePermission(A.View, S.TimeActivity)
  @ApiOperation({
    operationId: 'listObEmployees',
    summary:
      'List employees (id, name and active only without Employee manage-employees).',
  })
  getList(@Query() q: EmployeesQueryDto, @Req() req: AbilityRequest) {
    return this.employees.getList(q, canManageEmployees(req.ability));
  }

  @Get('employees/:id')
  @RequirePermission(A.View, S.TimeActivity)
  @ApiOperation({
    operationId: 'getObEmployee',
    summary:
      'An employee (id, name and active only without Employee manage-employees).',
  })
  getOne(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.employees.getOne(id, canManageEmployees(req.ability));
  }

  @Post('employees')
  @RequirePermission(A.Manage, S.Employee)
  @ApiOperation({
    operationId: 'createObEmployee',
    summary: 'Add an employee.',
  })
  create(@Body() dto: EmployeeDto) {
    return this.employees.create(dto);
  }

  @Put('employees/:id')
  @RequirePermission(A.Manage, S.Employee)
  @ApiOperation({ operationId: 'editObEmployee', summary: 'Edit an employee.' })
  edit(@Param('id', ParseIntPipe) id: number, @Body() dto: EmployeeDto) {
    return this.employees.edit(id, dto);
  }

  @Post('employees/:id/deactivate')
  @RequirePermission(A.Manage, S.Employee)
  @ApiOperation({
    operationId: 'deactivateObEmployee',
    summary: 'Make an employee inactive.',
  })
  deactivate(@Param('id', ParseIntPipe) id: number) {
    return this.employees.setActive(id, false);
  }

  @Post('employees/:id/reactivate')
  @RequirePermission(A.Manage, S.Employee)
  @ApiOperation({
    operationId: 'reactivateObEmployee',
    summary: 'Make an employee active again.',
  })
  reactivate(@Param('id', ParseIntPipe) id: number) {
    return this.employees.setActive(id, true);
  }

  @Delete('employees/:id')
  @RequirePermission(A.Manage, S.Employee)
  @ApiOperation({
    operationId: 'deleteObEmployee',
    summary: 'Delete an employee who has no time.',
  })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.employees.delete(id);
  }

  @Get('cost-rates/:workerType/:workerId')
  @RequirePermission(A.ViewCosts, S.Project)
  @ApiOperation({
    operationId: 'getObCostRates',
    summary: "A worker's effective-dated cost rates.",
  })
  getCostRates(
    @Param('workerType') workerType: string,
    @Param('workerId', ParseIntPipe) workerId: number,
  ) {
    return this.employees.getCostRates(workerTypeOf(workerType), workerId);
  }

  @Put('cost-rates/:workerType/:workerId')
  @RequirePermissions(
    { ability: A.ViewCosts, subject: S.Project },
    { ability: A.Manage, subject: S.Employee },
  )
  @ApiOperation({
    operationId: 'putObCostRates',
    summary: "Replace an employee's effective-dated cost rates.",
  })
  putCostRates(
    @Param('workerType') workerType: string,
    @Param('workerId', ParseIntPipe) workerId: number,
    @Body() dto: CostRatesDto,
  ) {
    return this.employees.putCostRates(workerTypeOf(workerType), workerId, dto);
  }
}

/** Evenbooks M7.2: project and time reports (report centre keys in REPORT_TYPES). */
@Controller('ob/project-reports')
@ApiTags('Evenbooks - Projects and time')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObProjectReportsController {
  constructor(private readonly reports: ProjectReportsService) {}

  @Get('project-profitability')
  @RequirePermissions(
    { ability: A.View, subject: S.Project },
    { ability: A.ViewCosts, subject: S.Project },
  )
  @ApiOperation({
    operationId: 'getObProjectProfitability',
    summary: 'Project profitability summary.',
  })
  profitability(@Query() q: ProfitabilityQueryDto) {
    return this.reports.profitability(q);
  }

  @Get('time-activities')
  @RequirePermission(A.View, S.TimeActivity)
  @ApiOperation({
    operationId: 'getObTimeActivitiesReport',
    summary: 'Time activities by employee or by customer detail.',
  })
  timeActivities(@Query() q: TimeReportQueryDto, @Req() req: AbilityRequest) {
    return this.reports.timeActivities(q, canViewCosts(req.ability));
  }

  @Get('unbilled-time')
  @RequirePermission(A.View, S.TimeActivity)
  @ApiOperation({
    operationId: 'getObUnbilledTimeReport',
    summary: 'Billable time not yet on an invoice.',
  })
  unbilledTime(@Query() q: TimeReportQueryDto) {
    return this.reports.unbilledTime(q);
  }
}
