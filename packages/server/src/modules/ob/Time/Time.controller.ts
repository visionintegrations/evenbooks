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
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { Ability } from '@casl/ability';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import {
  ObProjectAction as A,
  ObProjectSubject as S,
  canViewCosts,
} from '../Projects/projects.abilities';
import { TimeActivitiesService } from './TimeActivities.service';
import {
  TimeActivitiesQueryDto,
  TimeActivityDto,
  TimesheetDto,
  TimesheetQueryDto,
} from './dtos/Time.dto';

type AbilityRequest = Request & { ability?: Ability };

/** Evenbooks M7.2: time activities (non-posting). */
@Controller('ob/time-activities')
@ApiTags('Evenbooks - Projects and time')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObTimeActivitiesController {
  constructor(private readonly time: TimeActivitiesService) {}

  @Get()
  @RequirePermission(A.View, S.TimeActivity)
  @ApiOperation({
    operationId: 'listObTimeActivities',
    summary: 'List time activities.',
  })
  getList(@Query() q: TimeActivitiesQueryDto, @Req() req: AbilityRequest) {
    return this.time.getList(q, canViewCosts(req.ability));
  }

  @Get(':id')
  @RequirePermission(A.View, S.TimeActivity)
  @ApiOperation({
    operationId: 'getObTimeActivity',
    summary: 'A time activity.',
  })
  getOne(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.time.getOne(id, canViewCosts(req.ability));
  }

  @Post()
  @RequirePermission(A.Create, S.TimeActivity)
  @ApiOperation({
    operationId: 'createObTimeActivity',
    summary: 'Record a single time activity (posts nothing).',
  })
  create(@Body() dto: TimeActivityDto, @Req() req: AbilityRequest) {
    return this.time.create(dto, canViewCosts(req.ability));
  }

  @Put(':id')
  @RequirePermission(A.Edit, S.TimeActivity)
  @ApiOperation({
    operationId: 'editObTimeActivity',
    summary: 'Edit a time activity (billed: description only).',
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TimeActivityDto,
    @Req() req: AbilityRequest,
  ) {
    return this.time.edit(id, dto, canViewCosts(req.ability));
  }

  @Delete(':id')
  @RequirePermission(A.Delete, S.TimeActivity)
  @ApiOperation({
    operationId: 'deleteObTimeActivity',
    summary: 'Delete an unbilled time activity.',
  })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.time.delete(id);
  }
}

/** Evenbooks M7.2: weekly timesheets (each non-empty cell is one time activity). */
@Controller('ob/timesheets')
@ApiTags('Evenbooks - Projects and time')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObTimesheetsController {
  constructor(private readonly time: TimeActivitiesService) {}

  @Get()
  @RequirePermission(A.View, S.TimeActivity)
  @ApiOperation({
    operationId: 'getObTimesheet',
    summary: "A worker's week of time.",
  })
  get(@Query() q: TimesheetQueryDto, @Req() req: AbilityRequest) {
    return this.time.getTimesheet(q, canViewCosts(req.ability));
  }

  @Put()
  @RequirePermission(A.Edit, S.TimeActivity)
  @ApiOperation({
    operationId: 'putObTimesheet',
    summary: 'Save a whole week of time in one transaction.',
  })
  put(@Body() dto: TimesheetDto, @Req() req: AbilityRequest) {
    return this.time.putTimesheet(dto, canViewCosts(req.ability), req.ability);
  }
}
