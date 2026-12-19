import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Optional,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AppNameService } from '@/modules/ob/AppName/AppName.service';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import {
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Ability } from '@casl/ability';
import type { Request, Response } from 'express';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { MAX_FILE_BYTES } from '../Migration/qbo/QboSheet';
import { TieOutService } from './TieOut.service';
import { resultToCsv } from './csv';
import { TIE_OUT_REPORTS, TieOutReport, isTieOutReport } from './TieOut.types';

type AbilityRequest = Request & { ability?: Ability };

/** The engine's own read permission for each report. */
const REPORT_ACTION: Record<TieOutReport, ReportsAction> = {
  'trial-balance': ReportsAction.READ_TRIAL_BALANCE_SHEET,
  'profit-loss': ReportsAction.READ_PROFIT_LOSS,
  'balance-sheet': ReportsAction.READ_BALANCE_SHEET,
  'ar-aging': ReportsAction.READ_AR_AGING_SUMMARY,
  'ap-aging': ReportsAction.READ_AP_AGING_SUMMARY,
};

const canView = (req: AbilityRequest, report: TieOutReport) =>
  !!req.ability?.can(REPORT_ACTION[report], AbilitySubject.Report);

function assertView(req: AbilityRequest, report: TieOutReport) {
  if (!canView(req, report)) {
    throw new ForbiddenException(
      `You do not have permission to view the ${report} report`,
    );
  }
}

/**
 * Creating, re-mapping or deleting a saved run changes stored data, so report read alone is not
 * enough. Use the same Create + Edit level as the M2 opening-balance flow it belongs to (manual
 * journals).
 */
function assertCanChangeRun(req: AbilityRequest) {
  for (const action of ['Create', 'Edit']) {
    if (!req.ability?.can(action, AbilitySubject.ManualJournal)) {
      throw new ForbiddenException(
        `You do not have permission to change tie-out runs (${action} ${AbilitySubject.ManualJournal})`,
      );
    }
  }
}

const truthy = (v: unknown) =>
  v === true || v === 'true' || v === '1' || v === 1;

const ALLOWED_EXT = /\.(csv|xlsx|xls)$/i;

const RUN_BODY = {
  schema: {
    type: 'object',
    properties: {
      file: { type: 'string', format: 'binary' },
      report: { type: 'string', enum: [...TIE_OUT_REPORTS] },
      from_date: { type: 'string', example: '2026-01-01' },
      to_date: { type: 'string', example: '2026-03-31' },
      as_of: { type: 'string', example: '2025-12-31' },
      basis: { type: 'string', enum: ['accrual', 'cash'] },
      source: { type: 'string', example: 'qbo-csv' },
      accept_dates: { type: 'boolean' },
      content: { type: 'string', description: 'JSON alternative to file' },
      encoding: { type: 'string', enum: ['utf8', 'base64'] },
      file_name: { type: 'string' },
    },
    required: ['report'],
  },
};

/** Evenbooks M3: tie-out of Evenbooks reports against uploaded QuickBooks Online report exports. */
@Controller('ob/tie-out')
@ApiTags('Evenbooks - Tie-out')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObTieOutController {
  constructor(
    private readonly tieOut: TieOutService,
    @Optional() private readonly appNames?: AppNameService,
  ) {}

  @Get('context')
  @ApiOperation({
    operationId: 'obTieOutContext',
    summary:
      'Defaults for the tie-out set-up screen (the opening-balance conversion date).',
  })
  context() {
    return this.tieOut.context();
  }

  @Post('runs')
  @HttpCode(201)
  @ApiOperation({
    operationId: 'obTieOutCreateRun',
    summary:
      'Upload a QuickBooks Online report export (CSV or Excel) and compare it with the same Evenbooks report.',
  })
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiBody(RUN_BODY)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_FILE_BYTES },
    }),
  )
  createRun(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: Record<string, any>,
    @Req() req: AbilityRequest,
  ) {
    const raw = { ...(req.body ?? {}), ...(body ?? {}) };
    const pick = (snake: string, camel: string) => raw[snake] ?? raw[camel];
    const report = String(pick('report', 'report') ?? '');
    if (!isTieOutReport(report)) {
      throw new ServiceError(
        'TIEOUT_REPORT_UNKNOWN',
        `report must be one of ${TIE_OUT_REPORTS.join(', ')}.`,
      );
    }
    assertView(req, report);
    assertCanChangeRun(req);
    let buffer = file?.buffer;
    let fileName: string | undefined = file?.originalname;
    if (!buffer && typeof raw.content === 'string') {
      buffer = Buffer.from(
        raw.content,
        raw.encoding === 'base64' ? 'base64' : 'utf8',
      );
      fileName = pick('file_name', 'fileName');
    }
    if (!buffer || !buffer.length) {
      throw new ServiceError(
        'TIEOUT_FILE_REQUIRED',
        'Upload the report export as multipart `file`, or send its text as `content`.',
      );
    }
    if (buffer.length > MAX_FILE_BYTES) {
      throw new ServiceError(
        'TIEOUT_FILE_TOO_LARGE',
        'The file is larger than 10 MB.',
      );
    }
    if (file && fileName && !ALLOWED_EXT.test(fileName)) {
      throw new ServiceError(
        'TIEOUT_FILE_TYPE',
        'Upload a .csv or .xlsx export.',
      );
    }
    return this.tieOut.createRun({
      report,
      buffer,
      fileName,
      fromDate: pick('from_date', 'fromDate'),
      toDate: pick('to_date', 'toDate'),
      asOf: pick('as_of', 'asOf'),
      basis: pick('basis', 'basis'),
      source: pick('source', 'source'),
      acceptDates: truthy(pick('accept_dates', 'acceptDates')),
    });
  }

  @Get('runs')
  @ApiOperation({
    operationId: 'obTieOutListRuns',
    summary: 'Saved tie-out runs, newest first (50 per page).',
  })
  @ApiQuery({ name: 'report', required: false, enum: [...TIE_OUT_REPORTS] })
  @ApiQuery({ name: 'page', required: false })
  listRuns(
    @Query('report') report: string | undefined,
    @Query('page') page: string | undefined,
    @Req() req: AbilityRequest,
  ) {
    const allowed = TIE_OUT_REPORTS.filter((r) => canView(req, r));
    if (!allowed.length) {
      throw new ForbiddenException(
        'You do not have permission to view reports',
      );
    }
    return this.tieOut.listRuns(allowed, report, Number(page) || 1);
  }

  @Get('runs/:id')
  @ApiOperation({
    operationId: 'obTieOutGetRun',
    summary:
      'A saved tie-out run, compared again with the books as they are now.',
  })
  @ApiParam({ name: 'id', type: Number })
  async getRun(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AbilityRequest,
  ) {
    assertView(req, await this.tieOut.reportOf(id));
    return this.tieOut.getRun(id);
  }

  @Put('runs/:id/mappings')
  @ApiOperation({
    operationId: 'obTieOutUpdateMappings',
    summary:
      'Map QuickBooks lines to Evenbooks accounts or contacts by hand and compare again; optionally save them as external ids.',
  })
  @ApiParam({ name: 'id', type: Number })
  async updateMappings(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Record<string, any>,
    @Req() req: AbilityRequest,
  ) {
    const report = await this.tieOut.reportOf(id);
    assertView(req, report);
    assertCanChangeRun(req);
    const save = truthy(body?.save_as_external_id ?? body?.saveAsExternalId);
    if (save) {
      const subject =
        report === 'ar-aging'
          ? AbilitySubject.Customer
          : report === 'ap-aging'
            ? AbilitySubject.Vendor
            : AbilitySubject.Account;
      if (!req.ability?.can('Edit', subject)) {
        throw new ForbiddenException(
          `You do not have permission to Edit ${subject}`,
        );
      }
    }
    const lines = Array.isArray(body?.lines) ? body.lines : [];
    return this.tieOut.updateMappings(id, {
      save_as_external_id: save,
      lines: lines.map((l: any) => ({
        qbo_key: String(l?.qbo_key ?? l?.qboKey ?? ''),
        account_id: l?.account_id !== undefined ? l.account_id : l?.accountId,
        contact_id: l?.contact_id !== undefined ? l.contact_id : l?.contactId,
      })),
    });
  }

  @Get('runs/:id/export.csv')
  @ApiOperation({
    operationId: 'obTieOutExportCsv',
    summary: 'The tie-out result as CSV.',
  })
  @ApiParam({ name: 'id', type: Number })
  async exportCsv(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AbilityRequest,
    @Res() res: Response,
  ) {
    assertView(req, await this.tieOut.reportOf(id));
    const run = await this.tieOut.getRun(id);
    const csv = resultToCsv(run, (await this.appNames?.get()) ?? 'Evenbooks');
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="tie-out-${run.report}-${run.to_date}.csv"`,
    });
    res.send(csv);
  }

  @Delete('runs/:id')
  @ApiOperation({
    operationId: 'obTieOutDeleteRun',
    summary: 'Delete a saved tie-out run (not accounting data).',
  })
  @ApiParam({ name: 'id', type: Number })
  async deleteRun(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AbilityRequest,
  ) {
    assertView(req, await this.tieOut.reportOf(id));
    assertCanChangeRun(req);
    return this.tieOut.deleteRun(id);
  }
}
