import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { PublicRoute } from '@/modules/Auth/guards/jwt.guard';
import { AuthThrottle } from '@/modules/App/AppThrottle.throttlers';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CustomerAction } from '@/modules/Customers/types/Customers.types';
import { SaleInvoiceAction } from '@/modules/SaleInvoices/SaleInvoice.types';
import {
  CreateInvoiceShareLinkDto,
  PublicPayInvoiceDto,
} from '../Payments/dtos/Payments.dto';
import {
  PublicAcceptEstimateDto,
  PublicDeclineEstimateDto,
} from '../Estimates/dtos/Estimates.dto';
import { clientIp } from '../Estimates/Estimates.utils';
import { PublicInvoicesService } from './PublicInvoices.service';
import { CustomerPortalService } from './CustomerPortal.service';
import { CustomerPortalLinksService } from './CustomerPortalLinks.service';
import { sendPdf } from './Portal.pdf';
import { PortalViewsService, ViewerSession } from './PortalViews.service';

/** M7e: the optional dashboard session and user agent a "viewed" beacon carries. */
const viewerSession = (req: Request): ViewerSession => ({
  authorization: req.get('authorization') ?? undefined,
  organizationId: req.get('organization-id') ?? undefined,
  userAgent: req.get('user-agent') ?? undefined,
});

/**
 * Evenbooks M7a: public invoice view, PDF and pay behind an `ObInvoice` share token. No auth: the
 * 256-bit token is the credential, and the strict "auth" throttler limits guessing.
 */
@Controller('ob/public')
@ApiTags('Evenbooks - Public invoices')
@PublicRoute()
@AuthThrottle()
export class ObPublicInvoicesController {
  constructor(
    private readonly invoices: PublicInvoicesService,
    private readonly views: PortalViewsService,
  ) {}

  @Post('invoices/:token/viewed')
  @HttpCode(204)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary:
      'Beacon from the public invoice page after it rendered: records a customer view. Posts nothing.',
    operationId: 'obPublicInvoiceViewed',
  })
  async viewed(@Param('token') token: string, @Req() req: Request) {
    const { tenantId, invoiceId } = await this.invoices.viewTarget(token);
    await this.views.recordView(
      tenantId,
      invoiceId,
      'invoice_link',
      viewerSession(req),
    );
  }

  @Get('invoices/:token')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer view of an invoice shared by link.',
    operationId: 'obPublicInvoiceView',
  })
  view(@Param('token') token: string) {
    return this.invoices.view(token);
  }

  @Get('invoices/:token/pdf')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'PDF of an invoice shared by link.',
    operationId: 'obPublicInvoicePdf',
  })
  async pdf(@Param('token') token: string, @Res() res: Response) {
    sendPdf(res, await this.invoices.pdfFile(token));
  }

  @Post('invoices/:token/pay')
  @HttpCode(200)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Start an online payment of an invoice shared by link.',
    operationId: 'obPublicInvoicePay',
  })
  pay(
    @Param('token') token: string,
    @Body() dto: PublicPayInvoiceDto,
    @Req() req: Request,
  ) {
    return this.invoices.pay(token, dto, req.ip ?? null);
  }

  @Get('payments/:publicRef')
  @ApiParam({ name: 'publicRef', type: 'string' })
  @ApiOperation({
    summary: 'Status of an online payment, for the return page.',
    operationId: 'obPublicPaymentStatus',
  })
  status(@Param('publicRef') publicRef: string) {
    return this.invoices.paymentStatus(publicRef);
  }
}

/** Evenbooks M7b: share and turn off a customer's portal link (authenticated). */
@Controller('ob/customers')
@ApiTags('Evenbooks - Customer portal')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObCustomerPortalLinksController {
  constructor(private readonly links: CustomerPortalLinksService) {}

  @Post(':id/portal-link')
  @HttpCode(200)
  @RequirePermission(CustomerAction.Edit, AbilitySubject.Customer)
  @ApiOperation({
    summary: 'Create (or replace) the customer portal link.',
    operationId: 'obCustomerCreatePortalLink',
  })
  create(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateInvoiceShareLinkDto,
  ) {
    return this.links.createPortalLink(id, dto);
  }

  @Delete(':id/portal-link')
  @RequirePermission(CustomerAction.Edit, AbilitySubject.Customer)
  @ApiOperation({
    summary: 'Turn off the customer portal link.',
    operationId: 'obCustomerRevokePortalLink',
  })
  revoke(@Param('id', ParseIntPipe) id: number) {
    return this.links.revokePortalLink(id);
  }
}

/**
 * Evenbooks M7b: the customer portal (no auth: the 256-bit token is the credential, the strict
 * "auth" throttler limits guessing). Everything is scoped to the link's customer.
 */
@Controller('ob/public/portal')
@ApiTags('Evenbooks - Customer portal')
@PublicRoute()
@AuthThrottle()
export class ObPublicPortalController {
  constructor(
    private readonly portal: CustomerPortalService,
    private readonly views: PortalViewsService,
  ) {}

  @Post(':token/invoices/:invoiceId/viewed')
  @HttpCode(204)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary:
      'Customer portal: beacon after one invoice rendered; records a customer view. Posts nothing.',
    operationId: 'obPublicPortalInvoiceViewed',
  })
  async invoiceViewed(
    @Param('token') token: string,
    @Param('invoiceId', ParseIntPipe) invoiceId: number,
    @Req() req: Request,
  ) {
    const target = await this.portal.invoiceViewTarget(token, invoiceId);
    await this.views.recordView(
      target.tenantId,
      target.invoiceId,
      'portal',
      viewerSession(req),
    );
  }

  @Get(':token')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer portal: balances, invoices and estimates.',
    operationId: 'obPublicPortalView',
  })
  view(@Param('token') token: string) {
    return this.portal.summary(token);
  }

  @Get(':token/statement/pdf')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiQuery({ name: 'from', required: false, type: String })
  @ApiQuery({ name: 'to', required: false, type: String })
  @ApiOperation({
    summary: 'Customer portal: statement PDF (at most 24 months).',
    operationId: 'obPublicPortalStatementPdf',
  })
  async statement(
    @Param('token') token: string,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.portal.statementPdf(token, { from, to }));
  }

  @Get(':token/invoices/:invoiceId')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer portal: one invoice.',
    operationId: 'obPublicPortalInvoice',
  })
  invoice(
    @Param('token') token: string,
    @Param('invoiceId', ParseIntPipe) invoiceId: number,
  ) {
    return this.portal.invoice(token, invoiceId);
  }

  @Get(':token/invoices/:invoiceId/pdf')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer portal: invoice PDF.',
    operationId: 'obPublicPortalInvoicePdf',
  })
  async invoicePdf(
    @Param('token') token: string,
    @Param('invoiceId', ParseIntPipe) invoiceId: number,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.portal.invoicePdf(token, invoiceId));
  }

  @Post(':token/invoices/:invoiceId/pay')
  @HttpCode(200)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer portal: start an online payment of one invoice.',
    operationId: 'obPublicPortalInvoicePay',
  })
  pay(
    @Param('token') token: string,
    @Param('invoiceId', ParseIntPipe) invoiceId: number,
    @Body() dto: PublicPayInvoiceDto,
    @Req() req: Request,
  ) {
    return this.portal.payInvoice(token, invoiceId, dto, req.ip ?? null);
  }

  @Get(':token/estimates/:estimateId')
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer portal: one estimate.',
    operationId: 'obPublicPortalEstimate',
  })
  estimate(
    @Param('token') token: string,
    @Param('estimateId', ParseIntPipe) estimateId: number,
  ) {
    return this.portal.estimate(token, estimateId);
  }

  @Post(':token/estimates/:estimateId/accept')
  @HttpCode(200)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer portal: accept an estimate.',
    operationId: 'obPublicPortalEstimateAccept',
  })
  accept(
    @Param('token') token: string,
    @Param('estimateId', ParseIntPipe) estimateId: number,
    @Body() dto: PublicAcceptEstimateDto,
    @Req() req: Request,
  ) {
    return this.portal.respondEstimate(
      token,
      estimateId,
      'accept',
      dto.name,
      clientIp(req),
    );
  }

  @Post(':token/estimates/:estimateId/decline')
  @HttpCode(200)
  @ApiParam({ name: 'token', type: 'string' })
  @ApiOperation({
    summary: 'Customer portal: decline an estimate.',
    operationId: 'obPublicPortalEstimateDecline',
  })
  decline(
    @Param('token') token: string,
    @Param('estimateId', ParseIntPipe) estimateId: number,
    @Body() dto: PublicDeclineEstimateDto,
    @Req() req: Request,
  ) {
    return this.portal.respondEstimate(
      token,
      estimateId,
      'decline',
      dto.name,
      clientIp(req),
      dto.reason,
    );
  }
}

/** Evenbooks M7e: when invoices were viewed by the customer (authenticated). */
@Controller('ob/invoices')
@ApiTags('Evenbooks - Customer portal')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObInvoiceViewsController {
  constructor(private readonly views: PortalViewsService) {}

  @Get('views')
  @RequirePermission(SaleInvoiceAction.View, AbilitySubject.SaleInvoice)
  @ApiQuery({
    name: 'ids',
    type: 'string',
    description: 'Comma-separated invoice ids (max 200).',
  })
  @ApiOperation({
    summary: 'First and last customer view and view count per invoice.',
    operationId: 'obInvoiceViews',
  })
  async list(@Query('ids') ids: string | undefined) {
    const list = String(ids ?? '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .map(Number);
    return { data: await this.views.invoiceViews(list) };
  }
}
