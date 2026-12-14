import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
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
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { AcceptType } from '@/constants/accept-type';
import { TableSheet } from '@/modules/FinancialStatements/common/TableSheet';
import { TableSheetPdf } from '@/modules/FinancialStatements/common/TableSheetPdf';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { ObReportsAction } from '../reportPermissions';
import { ReportBuilderService } from './ReportBuilder.service';
import { ReportGroupsService } from './ReportGroups.service';
import {
  assertCanReadAnyReport,
  assertRawSourceAbility,
  assertSourceAbility,
} from './builderPermissions';
import { toTableData } from './aggregate';
import {
  ReportBuilderFieldsQueryDto,
  ReportBuilderSpecDto,
  ReportGroupDto,
} from './dtos/ReportBuilder.dto';

type AbilityRequest = Request & { ability?: Ability };

const fileName = (title: string) =>
  title
    .replace(/[^A-Za-z0-9 _-]+/g, '')
    .trim()
    .replace(/\s+/g, '-') || 'custom-report';

/** Evenbooks M7.4d: custom report builder (Reports → Custom reports → Create new report). */
@Controller('ob/reports/custom')
@ApiTags('Evenbooks - Reports')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ReportBuilderController {
  constructor(
    private readonly builder: ReportBuilderService,
    private readonly tableSheetPdf: TableSheetPdf,
    private readonly tenancy: TenancyContext,
  ) {}

  @Get('fields')
  @ApiOperation({
    summary: 'Field catalogue of a builder source (custom fields appended).',
    operationId: 'ReportBuilder_fields',
  })
  fields(
    @Query() query: ReportBuilderFieldsQueryDto,
    @Req() req: AbilityRequest,
  ) {
    const source = query.source ?? 'transactions';
    assertSourceAbility(req.ability, source);
    return this.builder.fields(source, req.ability);
  }

  @Post('validate')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Validate a builder spec without running it.',
    operationId: 'ReportBuilder_validate',
  })
  async validate(
    @Body() dto: ReportBuilderSpecDto,
    @Req() req: AbilityRequest,
  ) {
    // Source ability first, so validation errors don't describe a source the caller can't use.
    assertRawSourceAbility(req.ability, dto.spec);
    const spec = await this.builder.validate(dto.spec, req.ability);
    assertSourceAbility(req.ability, spec.source);
    return { valid: true, spec };
  }

  // Run permission depends on the spec's source, so it is checked in the handler.
  @Post('run')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Run a builder spec: JSON rows, or a PDF / spreadsheet / CSV export by Accept header.',
    operationId: 'ReportBuilder_run',
  })
  @ApiProduces(
    AcceptType.ApplicationJson,
    AcceptType.ApplicationPdf,
    AcceptType.ApplicationXlsx,
    AcceptType.ApplicationCsv,
  )
  async run(
    @Body() dto: ReportBuilderSpecDto,
    @Req() req: AbilityRequest,
    @Res({ passthrough: true }) res: Response,
    @Headers('accept') acceptHeader?: string,
  ) {
    assertRawSourceAbility(req.ability, dto.spec);
    const spec = await this.builder.validate(dto.spec, req.ability);
    assertSourceAbility(req.ability, spec.source);
    const report = await this.builder.run(spec, req.ability);
    const accept = acceptHeader || '';
    const wantsXlsx =
      accept.includes(AcceptType.ApplicationXlsx) ||
      accept.includes('spreadsheetml');
    const wantsCsv =
      accept.includes(AcceptType.ApplicationCsv) || accept.includes('text/csv');
    if (
      !wantsXlsx &&
      !wantsCsv &&
      !accept.includes(AcceptType.ApplicationPdf)
    ) {
      return report;
    }
    const name = fileName(report.title);
    if (wantsXlsx || wantsCsv) {
      // Spreadsheet formula escaping applies to CSV/XLSX only, not the PDF.
      const table = toTableData(report);
      if (wantsCsv && !wantsXlsx) {
        const csv = new TableSheet(table as any).convertToCSV();
        res.setHeader(
          'Content-Disposition',
          `attachment; filename=${name}.csv`,
        );
        res.setHeader('Content-Type', 'text/csv');
        res.send(csv);
        return;
      }
      const sheet = new TableSheet(table as any);
      const buffer = sheet.convertToBuffer(sheet.convertToXLSX(), 'xlsx');
      res.setHeader('Content-Disposition', `attachment; filename=${name}.xlsx`);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.send(buffer);
      return;
    }
    const table = toTableData(report, { escapeFormulas: false });
    const metadata = await this.tenancy.getTenantMetadata();
    const q = report.query as { fromDate?: string; toDate?: string };
    const period =
      q.fromDate || q.toDate ? `${q.fromDate ?? ''} - ${q.toDate ?? ''}` : '';
    const pdf = await this.tableSheetPdf.convertToPdf(
      table as any,
      metadata?.name ?? '',
      report.title,
      period,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': pdf.length,
      'Content-Disposition': `inline; filename="${name}.pdf"`,
    });
    res.send(pdf);
  }
}

/** Evenbooks M7.4d: groups (folders) for saved reports. */
@Controller('ob/report-groups')
@ApiTags('Evenbooks - Reports')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ReportGroupsController {
  constructor(private readonly groups: ReportGroupsService) {}

  // Any user who can run a builder source or read any report (checked in the handler).
  @Get()
  @ApiOperation({
    summary: 'List report groups.',
    operationId: 'ReportGroups_list',
  })
  list(@Req() req: AbilityRequest) {
    assertCanReadAnyReport(req.ability);
    return this.groups.list();
  }

  @Post()
  @RequirePermission(
    ObReportsAction.MANAGE_SAVED_REPORTS,
    AbilitySubject.Report,
  )
  @ApiOperation({
    summary: 'Create a report group.',
    operationId: 'ReportGroups_create',
  })
  create(@Body() dto: ReportGroupDto) {
    return this.groups.create(dto.name);
  }

  @Put(':id')
  @RequirePermission(
    ObReportsAction.MANAGE_SAVED_REPORTS,
    AbilitySubject.Report,
  )
  @ApiOperation({
    summary: 'Rename a report group.',
    operationId: 'ReportGroups_edit',
  })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReportGroupDto,
    @Req() req: AbilityRequest,
  ) {
    return this.groups.rename(id, dto.name, req.ability);
  }

  @Delete(':id')
  @RequirePermission(
    ObReportsAction.MANAGE_SAVED_REPORTS,
    AbilitySubject.Report,
  )
  @ApiOperation({
    summary: 'Delete a report group (its reports stay, ungrouped).',
    operationId: 'ReportGroups_delete',
  })
  delete(@Param('id', ParseIntPipe) id: number, @Req() req: AbilityRequest) {
    return this.groups.delete(id, req.ability);
  }
}
