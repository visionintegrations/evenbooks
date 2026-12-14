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
import type { Ability } from '@casl/ability';
import type { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import {
  RequirePermission,
  RequirePermissions,
} from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { BudgetAction } from '@/modules/Budgets/types/Budgets.types';
import { BudgetsFeatureGuard } from '@/modules/Budgets/BudgetsFeatureGuard';
import {
  BudgetGridQueryDto,
  BudgetPrefillDto,
  BudgetReportQueryDto,
  CopyObBudgetDto,
  CreateObBudgetDto,
  EditObBudgetDto,
  SaveBudgetGridDto,
} from './dtos/ObBudgets.dto';
import { ObBudgetsService } from './ObBudgets.service';
import { ObBudgetReportsService } from './ObBudgetReports.service';

type AbilityRequest = Request & { ability?: Ability };

/** Evenbooks M7.4c: budgets with intervals, subdivisions and a grid. */
@Controller('ob/budgets')
@ApiTags('Evenbooks - Budgets')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard, BudgetsFeatureGuard)
export class ObBudgetsController {
  constructor(private readonly budgets: ObBudgetsService) {}

  @Get()
  @RequirePermission(BudgetAction.View, AbilitySubject.Budget)
  @ApiOperation({ summary: 'List budgets.', operationId: 'ObBudgets_list' })
  list() {
    return this.budgets.list();
  }

  @Post()
  @RequirePermission(BudgetAction.Create, AbilitySubject.Budget)
  @ApiOperation({
    summary: 'Create a budget (optionally pre-filled from a past year).',
    operationId: 'ObBudgets_create',
  })
  create(@Body() dto: CreateObBudgetDto, @Req() req: AbilityRequest) {
    return this.budgets.create(dto, req.ability);
  }

  @Post('prefill')
  @RequirePermissions(
    { ability: BudgetAction.Create, subject: AbilitySubject.Budget },
    { ability: ReportsAction.READ_PROFIT_LOSS, subject: AbilitySubject.Report },
  )
  @ApiOperation({
    summary: 'Preview budget amounts from a past fiscal year’s actuals.',
    operationId: 'ObBudgets_prefill',
  })
  prefill(@Body() dto: BudgetPrefillDto, @Req() req: AbilityRequest) {
    return this.budgets.prefill(dto, req.ability);
  }

  @Get(':id')
  @RequirePermission(BudgetAction.View, AbilitySubject.Budget)
  @ApiOperation({ summary: 'Get a budget.', operationId: 'ObBudgets_get' })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.budgets.get(id);
  }

  @Put(':id')
  @RequirePermission(BudgetAction.Edit, AbilitySubject.Budget)
  @ApiOperation({
    summary: 'Rename a budget or change its interval or subdivision.',
    operationId: 'ObBudgets_edit',
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditObBudgetDto,
    @Req() req: AbilityRequest,
  ) {
    return this.budgets.update(id, dto, req.ability);
  }

  @Delete(':id')
  @RequirePermission(BudgetAction.Delete, AbilitySubject.Budget)
  @ApiOperation({
    summary: 'Delete a budget.',
    operationId: 'ObBudgets_delete',
  })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.budgets.delete(id);
  }

  @Post(':id/copy')
  @RequirePermissions(
    { ability: BudgetAction.View, subject: AbilitySubject.Budget },
    { ability: BudgetAction.Create, subject: AbilitySubject.Budget },
  )
  @ApiOperation({ summary: 'Copy a budget.', operationId: 'ObBudgets_copy' })
  copy(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CopyObBudgetDto,
    @Req() req: AbilityRequest,
  ) {
    return this.budgets.copy(id, dto, req.ability);
  }

  @Get(':id/grid')
  @RequirePermission(BudgetAction.View, AbilitySubject.Budget)
  @ApiOperation({
    summary: 'Budget grid for one subdivision.',
    operationId: 'ObBudgets_grid',
  })
  grid(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: BudgetGridQueryDto,
    @Req() req: AbilityRequest,
  ) {
    return this.budgets.grid(id, query.subdivisionId ?? null, req.ability);
  }

  @Put(':id/grid')
  @RequirePermission(BudgetAction.Edit, AbilitySubject.Budget)
  @ApiOperation({
    summary:
      'Save budget grid cells (period amounts; quarter/year split by month).',
    operationId: 'ObBudgets_saveGrid',
  })
  saveGrid(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveBudgetGridDto,
    @Req() req: AbilityRequest,
  ) {
    return this.budgets.saveGrid(id, dto, req.ability);
  }
}

/** Evenbooks M7.4c: Budget overview and Budget vs. actuals reports. */
@Controller('ob/reports')
@ApiTags('Evenbooks - Budgets')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard, BudgetsFeatureGuard)
export class ObBudgetReportsController {
  constructor(private readonly reports: ObBudgetReportsService) {}

  @Get('budget-overview')
  @RequirePermissions(
    { ability: BudgetAction.View, subject: AbilitySubject.Budget },
    {
      ability: ReportsAction.READ_BUDGET_VS_ACTUAL,
      subject: AbilitySubject.Report,
    },
  )
  @ApiOperation({
    summary: 'Budget overview (budget amounts in the P&L layout).',
    operationId: 'ObBudgetReports_overview',
  })
  overview(@Query() query: BudgetReportQueryDto, @Req() req: AbilityRequest) {
    return this.reports.overview(query, req.ability);
  }

  @Get('budget-vs-actuals')
  @RequirePermissions(
    { ability: BudgetAction.View, subject: AbilitySubject.Budget },
    {
      ability: ReportsAction.READ_BUDGET_VS_ACTUAL,
      subject: AbilitySubject.Report,
    },
  )
  @ApiOperation({
    summary: 'Budget vs. actuals by period or subdivision.',
    operationId: 'ObBudgetReports_budgetVsActuals',
  })
  budgetVsActuals(
    @Query() query: BudgetReportQueryDto,
    @Req() req: AbilityRequest,
  ) {
    return this.reports.budgetVsActuals(query, req.ability);
  }
}
