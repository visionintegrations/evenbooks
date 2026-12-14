import { Request } from 'express';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import {
  RequirePermission,
  RequirePermissions,
} from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { SaleEstimateAction } from '@/modules/SaleEstimates/types/SaleEstimates.types';
import { SaleInvoiceAction } from '@/modules/SaleInvoices/SaleInvoice.types';
import { PublicRoute } from '@/modules/Auth/guards/jwt.guard';
import { AuthThrottle } from '@/modules/App/AppThrottle.throttlers';
import { EstimateStatusService } from './EstimateStatus.service';
import { EstimateMemoService } from './EstimateMemo.service';
import { ProgressInvoicingService } from './ProgressInvoicing.service';
import { clientIp } from './Estimates.utils';
import {
  CreateAcceptanceLinkDto,
  CreateProgressInvoiceDto,
  PublicAcceptEstimateDto,
  PublicDeclineEstimateDto,
  UpdateEstimateMemoDto,
  UpdateEstimateStatusDto,
} from './dtos/Estimates.dto';
import { parseIdList } from './Estimates.utils';

/** Evenbooks B2: estimate status, acceptance links and progress invoicing. */
@Controller('ob/estimates')
@ApiTags('Evenbooks - Estimates')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObEstimatesController {
  constructor(
    private readonly status: EstimateStatusService,
    private readonly progress: ProgressInvoicingService,
    private readonly memos: EstimateMemoService,
  ) {}

  @Get('statuses')
  @RequirePermission(SaleEstimateAction.View, AbilitySubject.SaleEstimate)
  @ApiQuery({
    name: 'ids',
    type: 'string',
    description: 'Comma-separated estimate ids (at most 1000)',
  })
  @ApiOperation({
    summary:
      'Status (and partially invoiced flag) of many estimates, for lists.',
    operationId: 'obEstimateStatuses',
  })
  getStatuses(@Query('ids') ids: unknown) {
    return this.status.getStatuses(parseIdList(ids));
  }

  @Get(':id/summary')
  @RequirePermission(SaleEstimateAction.View, AbilitySubject.SaleEstimate)
  @ApiOperation({
    summary:
      'Estimate status, invoiced-to-date and remaining per line, linked invoices.',
    operationId: 'obEstimateSummary',
  })
  getSummary(@Param('id', ParseIntPipe) id: number) {
    return this.status.getSummary(id);
  }

  @Put(':id/status')
  @RequirePermission(SaleEstimateAction.Edit, AbilitySubject.SaleEstimate)
  @ApiOperation({
    summary:
      'Update the estimate status (pending, accepted, rejected, closed).',
    operationId: 'obEstimateUpdateStatus',
  })
  updateStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateEstimateStatusDto,
  ) {
    return this.status.updateStatus(id, dto);
  }

  @Get(':id/memo')
  @RequirePermission(SaleEstimateAction.View, AbilitySubject.SaleEstimate)
  @ApiOperation({
    summary: 'Internal memo of an estimate (not shown to the customer).',
    operationId: 'obEstimateGetMemo',
  })
  getMemo(@Param('id', ParseIntPipe) id: number) {
    return this.memos.getMemo(id);
  }

  @Put(':id/memo')
  @RequirePermission(SaleEstimateAction.Edit, AbilitySubject.SaleEstimate)
  @ApiOperation({
    summary: 'Set or clear the internal memo of an estimate.',
    operationId: 'obEstimateUpdateMemo',
  })
  updateMemo(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateEstimateMemoDto,
  ) {
    return this.memos.setMemo(id, dto.memo);
  }

  @Post(':id/acceptance-link')
  @RequirePermission(SaleEstimateAction.Edit, AbilitySubject.SaleEstimate)
  @ApiOperation({
    summary: 'Create (rotate) the public accept/decline link of an estimate.',
    operationId: 'obEstimateCreateAcceptanceLink',
  })
  createAcceptanceLink(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateAcceptanceLinkDto,
  ) {
    return this.status.createAcceptanceLink(id, dto);
  }

  @Get(':id/acceptance-link')
  // The live link lets anyone accept for the customer, so reading it needs Edit (as create/revoke do).
  @RequirePermission(SaleEstimateAction.Edit, AbilitySubject.SaleEstimate)
  @ApiOperation({
    summary:
      'The current unexpired acceptance link of an estimate, or null (does not rotate it).',
    operationId: 'obEstimateGetAcceptanceLink',
  })
  getAcceptanceLink(@Param('id', ParseIntPipe) id: number) {
    return this.status.getAcceptanceLink(id);
  }

  @Delete(':id/acceptance-link')
  @RequirePermission(SaleEstimateAction.Edit, AbilitySubject.SaleEstimate)
  @ApiOperation({
    summary: 'Revoke the public acceptance link of an estimate.',
    operationId: 'obEstimateRevokeAcceptanceLink',
  })
  revokeAcceptanceLink(@Param('id', ParseIntPipe) id: number) {
    return this.status.revokeAcceptanceLink(id);
  }

  @Post(':id/progress-invoices')
  // Reads the estimate and returns its summary, so it also needs estimate View.
  @RequirePermissions(
    { ability: SaleInvoiceAction.Create, subject: AbilitySubject.SaleInvoice },
    { ability: SaleEstimateAction.View, subject: AbilitySubject.SaleEstimate },
  )
  @ApiOperation({
    summary:
      'Create an invoice for a percentage, per-line amounts or the remainder of an estimate.',
    operationId: 'obEstimateCreateProgressInvoice',
  })
  async createProgressInvoice(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateProgressInvoiceDto,
  ) {
    const result = await this.progress.createProgressInvoice(id, dto);
    return { ...result, estimate: await this.status.getSummary(id) };
  }
}

/** Evenbooks B2: invoice -> source estimate link. */
@Controller('ob/invoices')
@ApiTags('Evenbooks - Estimates')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObInvoiceEstimateController {
  constructor(private readonly status: EstimateStatusService) {}

  @Get(':id/source-estimate')
  @RequirePermission(SaleInvoiceAction.View, AbilitySubject.SaleInvoice)
  @ApiOperation({
    summary: 'The estimate an invoice was created from (null if none).',
    operationId: 'obInvoiceSourceEstimate',
  })
  getSourceEstimate(@Param('id', ParseIntPipe) id: number) {
    return this.status.getSourceEstimate(id);
  }
}

/**
 * Evenbooks B2: public customer view and accept/decline of an estimate. No auth: the 256-bit
 * token is the credential, and the strict "auth" throttler limits guessing.
 */
@Controller('ob/public/estimates')
@ApiTags('Evenbooks - Public estimates')
@PublicRoute()
@AuthThrottle()
export class ObPublicEstimatesController {
  constructor(private readonly status: EstimateStatusService) {}

  @Get(':token')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer view of an estimate shared by link.',
    operationId: 'obPublicEstimateView',
  })
  view(@Param('token') token: string) {
    return this.status.getPublicEstimate(token);
  }

  @Post(':token/accept')
  @HttpCode(200)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Accept an estimate shared by link.',
    operationId: 'obPublicEstimateAccept',
  })
  accept(
    @Param('token') token: string,
    @Body() dto: PublicAcceptEstimateDto,
    @Req() req: Request,
  ) {
    return this.status.respondPublic(token, 'accept', dto.name, clientIp(req));
  }

  @Post(':token/decline')
  @HttpCode(200)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Decline an estimate shared by link.',
    operationId: 'obPublicEstimateDecline',
  })
  decline(
    @Param('token') token: string,
    @Body() dto: PublicDeclineEstimateDto,
    @Req() req: Request,
  ) {
    return this.status.respondPublic(
      token,
      'decline',
      dto.name,
      clientIp(req),
      dto.reason,
    );
  }
}
