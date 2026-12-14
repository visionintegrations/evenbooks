import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Ability } from '@casl/ability';
import type { Request, Response } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { isAdmin } from '@/modules/ob/Reports/reportPermissions';
import { ReportSchedulesService } from './ReportSchedules.service';
import { ReportScheduleRunner } from './ReportScheduleRunner.service';
import { ReportScheduleSettingsService } from './ReportScheduleSettings.service';
import { SCHEDULE_REPORTS } from './ReportSchedules.types';
import { schedulableReportTypes } from './reportKinds';
import { testClockEnabled } from './testClock';
import {
  CreateReportScheduleDto,
  EditReportScheduleDto,
  ListReportSchedulesQueryDto,
  PreviewQueryDto,
  ReportScheduleSettingsDto,
  RunDueDto,
  SendNowDto,
} from './dtos/ReportSchedules.dto';

type AbilityRequest = Request & { ability?: Ability };

/**
 * Evenbooks M7.4e: report email schedules (Custom reports > Set email schedule). Every endpoint needs the
 * `schedule-reports` Report ability (admins have it through "manage all").
 */
@Controller('ob/report-schedules')
@ApiTags('Evenbooks - Report schedules')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ReportSchedulesController {
  constructor(
    private readonly schedules: ReportSchedulesService,
    private readonly runner: ReportScheduleRunner,
    private readonly settings: ReportScheduleSettingsService,
  ) {}

  @Get('settings')
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Recipient settings: the domains outside the organization schedules may email, and the schedulable report types.',
    operationId: 'ObReportSchedules_getSettings',
  })
  async getSettings() {
    return {
      ...(await this.settings.getSettings()),
      schedulableReportTypes: schedulableReportTypes(),
    };
  }

  @Put('settings')
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Replace the allowed recipient domains (admin only, audit-logged).',
    operationId: 'ObReportSchedules_putSettings',
  })
  putSettings(
    @Body() dto: ReportScheduleSettingsDto,
    @Req() req: AbilityRequest,
  ) {
    return this.settings.setAllowedDomains(dto.allowedDomains, req.ability);
  }

  @Post('run-due')
  @HttpCode(200)
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Dev/test only (OB_REPORT_SCHEDULE_TEST_CLOCK): run the schedules due on a date. Admin only.',
    operationId: 'ObReportSchedules_runDue',
  })
  async runDue(@Body() dto: RunDueDto, @Req() req: AbilityRequest) {
    if (!testClockEnabled(process.env) || !isAdmin(req.ability)) {
      throw new NotFoundException();
    }
    return { runs: await this.runner.runDue(dto.asOf) };
  }

  @Get()
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'List report schedules.',
    operationId: 'ObReportSchedules_list',
  })
  list(
    @Query() query: ListReportSchedulesQueryDto,
    @Req() req: AbilityRequest,
  ) {
    return this.schedules.list(query.includeEnded === 'true', req.ability);
  }

  @Post()
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Schedule a saved report by email. Recipients must be organization users or on an allowed domain.',
    operationId: 'ObReportSchedules_create',
  })
  create(@Body() dto: CreateReportScheduleDto, @Req() req: AbilityRequest) {
    return this.schedules.create(dto, req.ability);
  }

  @Get(':id')
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'Get one report schedule.',
    operationId: 'ObReportSchedules_get',
  })
  get(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.schedules.get(id, req.ability);
  }

  @Put(':id')
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Edit a report schedule (owner or admin; the editor becomes the owner).',
    operationId: 'ObReportSchedules_edit',
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditReportScheduleDto,
    @Req() req: AbilityRequest,
  ) {
    return this.schedules.edit(id, dto, req.ability);
  }

  @Delete(':id')
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'End a report schedule (its run history is kept).',
    operationId: 'ObReportSchedules_end',
  })
  end(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.schedules.end(id, req.ability);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'Pause a report schedule.',
    operationId: 'ObReportSchedules_pause',
  })
  pause(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.schedules.pause(id, req.ability);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'Resume a report schedule from today (missed dates are skipped).',
    operationId: 'ObReportSchedules_resume',
  })
  resume(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.schedules.resume(id, req.ability);
  }

  @Post(':id/send-now')
  @HttpCode(200)
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Send the report now: to you only, or with to_recipients=true to the schedule recipients (owner or admin).',
    operationId: 'ObReportSchedules_sendNow',
  })
  sendNow(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SendNowDto,
    @Req() req: AbilityRequest,
  ) {
    return this.runner.sendNow(id, !!dto.toRecipients, req.ability);
  }

  @Get(':id/runs')
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'Send history (latest 100).',
    operationId: 'ObReportSchedules_runs',
  })
  runs(@Param('id', ParseIntPipe) id: number) {
    return this.schedules.runs(id);
  }

  @Get(':id/preview')
  @RequirePermission(SCHEDULE_REPORTS, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Download the attachment a run on as_of would send (for the caller, with the caller permissions).',
    operationId: 'ObReportSchedules_preview',
  })
  async preview(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PreviewQueryDto,
    @Req() req: AbilityRequest,
    @Res() res: Response,
  ) {
    const format = query.format ?? 'xlsx';
    const file = await this.runner.preview(id, format, query.asOf, req.ability);
    res.set({
      'Content-Type':
        format === 'pdf'
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${file.filename.replace(/"/g, '')}"`,
      'X-Report-Period': `${file.period.fromDate}..${file.period.toDate}`,
    });
    res.send(file.content);
  }
}
