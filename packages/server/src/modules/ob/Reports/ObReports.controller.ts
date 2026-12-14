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
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import {
  ContactSummaryQueryDto,
  DocumentListQueryDto,
  EditSavedReportDto,
  OpenDocumentsQueryDto,
  ProfitLossByContactQueryDto,
  SavedReportDto,
  TransactionReportQueryDto,
} from './dtos/ObReports.dto';
import { ObReportsService } from './ObReports.service';
import { SavedReportsService } from './SavedReports.service';
import {
  ObReportsAction,
  assertReportAbility,
  reportActionFor,
} from './reportPermissions';

type AbilityRequest = Request & { ability?: Ability };

/** Evenbooks C3: standard reports the engine lacks, with drill-down queries. */
@Controller('ob/reports')
@ApiTags('Evenbooks - Reports')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObReportsController {
  constructor(private readonly reports: ObReportsService) {}

  @Get('transactions')
  @RequirePermission(ReportsAction.READ_GENERAL_LEDGET, AbilitySubject.Report)
  @ApiOperation({
    summary:
      'Transaction detail / list (by account, contact or date); the drill-down target of every report cell.',
    operationId: 'ObReports_transactions',
  })
  transactions(@Query() query: TransactionReportQueryDto) {
    return this.reports.transactions(query);
  }

  @Get('profit-loss-by-contact')
  @RequirePermission(ReportsAction.READ_PROFIT_LOSS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'Profit and Loss by Customer (or Vendor).',
    operationId: 'ObReports_profitLossByContact',
  })
  profitLossByContact(@Query() query: ProfitLossByContactQueryDto) {
    return this.reports.profitLossByContact(query);
  }

  @Get('contact-summary')
  @RequirePermission(ReportsAction.READ_PROFIT_LOSS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'Sales / Income by Customer Summary, Expenses by Vendor Summary.',
    operationId: 'ObReports_contactSummary',
  })
  contactSummary(@Query() query: ContactSummaryQueryDto) {
    return this.reports.contactSummary(query);
  }

  // Permission depends on `type` (A/R vs A/P aging), so it is checked in the handler.
  @Get('open-documents')
  @ApiOperation({
    summary:
      'Open Invoices, A/R Aging Detail, Collections, Unpaid Bills, A/P Aging Detail.',
    operationId: 'ObReports_openDocuments',
  })
  openDocuments(
    @Query() query: OpenDocumentsQueryDto,
    @Req() req: AbilityRequest,
  ) {
    assertReportAbility(
      req.ability,
      reportActionFor('open-documents', query.type),
    );
    return this.reports.openDocuments(query);
  }

  // Permission depends on `type` (customers vs vendors), so it is checked in the handler.
  @Get('document-list')
  @ApiOperation({
    summary: 'Invoice List, Bill Payment List.',
    operationId: 'ObReports_documentList',
  })
  documentList(
    @Query() query: DocumentListQueryDto,
    @Req() req: AbilityRequest,
  ) {
    assertReportAbility(
      req.ability,
      reportActionFor('document-list', query.type),
    );
    return this.reports.documentList(query);
  }
}

/** Evenbooks C3: saved report customisations (Custom reports tab). */
@Controller('ob/saved-reports')
@ApiTags('Evenbooks - Reports')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class SavedReportsController {
  constructor(private readonly saved: SavedReportsService) {}

  @Get()
  @RequirePermission(ReportsAction.READ_PROFIT_LOSS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'List saved reports.',
    operationId: 'SavedReports_list',
  })
  list(@Req() req: AbilityRequest) {
    return this.saved.list(req.ability);
  }

  @Get(':id')
  @RequirePermission(ReportsAction.READ_PROFIT_LOSS, AbilitySubject.Report)
  @ApiOperation({
    summary: 'Get a saved report.',
    operationId: 'SavedReports_get',
  })
  get(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.saved.get(id, req.ability);
  }

  @Post()
  @RequirePermission(
    ObReportsAction.MANAGE_SAVED_REPORTS,
    AbilitySubject.Report,
  )
  @ApiOperation({
    summary: 'Save a report customisation.',
    operationId: 'SavedReports_create',
  })
  create(@Body() dto: SavedReportDto, @Req() req: AbilityRequest) {
    return this.saved.create(dto, req.ability);
  }

  @Put(':id')
  @RequirePermission(
    ObReportsAction.MANAGE_SAVED_REPORTS,
    AbilitySubject.Report,
  )
  @ApiOperation({
    summary: 'Rename or update a saved report.',
    operationId: 'SavedReports_edit',
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditSavedReportDto,
    @Req() req: AbilityRequest,
  ) {
    return this.saved.edit(id, dto, req.ability);
  }

  @Delete(':id')
  @RequirePermission(
    ObReportsAction.MANAGE_SAVED_REPORTS,
    AbilitySubject.Report,
  )
  @ApiOperation({
    summary: 'Delete a saved report.',
    operationId: 'SavedReports_delete',
  })
  delete(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.saved.delete(id, req.ability);
  }
}
