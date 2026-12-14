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
  RawBodyRequest,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { SaleInvoiceAction } from '@/modules/SaleInvoices/SaleInvoice.types';
import { PaymentReceiveAction } from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { PublicRoute } from '@/modules/Auth/guards/jwt.guard';
import { AuthThrottle } from '@/modules/App/AppThrottle.throttlers';
import { PaymentsSettingsService } from './PaymentsSettings.service';
import { InvoicePaymentsService } from './InvoicePayments.service';
import { PaymentSettlementService } from './PaymentSettlement.service';
import { TestCheckoutService } from './TestCheckout.service';
import { PaymentRefundService } from './PaymentRefund.service';
import {
  CreateInvoiceShareLinkDto,
  InvoicePaymentOptionsDto,
  RefundIntentDto,
  ResolveIntentDto,
  TestCheckoutApproveDto,
  UpdatePaymentsSettingsDto,
} from './dtos/Payments.dto';

/** Evenbooks M7a: Settings -> Payments and the online payments review queue. */
@Controller('ob/payments')
@ApiTags('Evenbooks - Payments')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObPaymentsController {
  constructor(
    private readonly settings: PaymentsSettingsService,
    private readonly invoicePayments: InvoicePaymentsService,
    private readonly refunds: PaymentRefundService,
  ) {}

  @Get('settings')
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiOperation({
    summary: 'Online payment providers, deposit account and defaults.',
    operationId: 'obPaymentsGetSettings',
  })
  getSettings() {
    return this.settings.getSettings();
  }

  @Put('settings')
  @RequirePermission(PreferencesAction.Mutate, AbilitySubject.Preferences)
  @ApiOperation({
    summary: 'Update online payment settings.',
    operationId: 'obPaymentsUpdateSettings',
  })
  updateSettings(@Body() dto: UpdatePaymentsSettingsDto) {
    return this.settings.updateSettings(dto);
  }

  @Get('intents')
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiQuery({ name: 'invoice_id', required: false, type: Number })
  @ApiQuery({ name: 'needs_review', required: false, type: Boolean })
  @ApiQuery({ name: 'payment_received_id', required: false, type: Number })
  @ApiOperation({
    summary: 'Online payment attempts (invoice activity and review queue).',
    operationId: 'obPaymentsListIntents',
  })
  listIntents(@Query() query: Record<string, string | undefined>) {
    const invoiceId = query.invoiceId ?? query.invoice_id;
    const needsReview = query.needsReview ?? query.needs_review;
    const paymentReceivedId =
      query.paymentReceivedId ?? query.payment_received_id;
    return this.invoicePayments.listIntents({
      invoiceId: invoiceId ? Number(invoiceId) || undefined : undefined,
      paymentReceivedId: paymentReceivedId
        ? Number(paymentReceivedId) || undefined
        : undefined,
      needsReview:
        needsReview === undefined
          ? undefined
          : needsReview === 'true' || needsReview === '1',
    });
  }

  @Post('intents/:id/resolve')
  @HttpCode(200)
  @RequirePermission(PaymentReceiveAction.Edit, AbilitySubject.PaymentReceive)
  @ApiOperation({
    summary: 'Clear the review flag of an online payment, with a note.',
    operationId: 'obPaymentsResolveIntent',
  })
  resolveIntent(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResolveIntentDto,
  ) {
    return this.invoicePayments.resolveIntent(id, dto.note);
  }

  @Post('intents/:id/refund')
  @HttpCode(200)
  // A refund voids the Payment Received, so it needs the same right as a void.
  @RequirePermission(PaymentReceiveAction.Delete, AbilitySubject.PaymentReceive)
  @ApiOperation({
    summary:
      'Refund an online payment in full; the payment is voided once the provider confirms.',
    operationId: 'obPaymentsRefundIntent',
  })
  refundIntent(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RefundIntentDto,
  ) {
    return this.refunds.refund(id, { testOutcome: dto?.testOutcome });
  }
}

/** Evenbooks M7a: per-invoice online payment options and share link. */
@Controller('ob/invoices')
@ApiTags('Evenbooks - Payments')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObInvoicePaymentsController {
  constructor(private readonly invoicePayments: InvoicePaymentsService) {}

  @Get(':id/payment-options')
  @RequirePermission(SaleInvoiceAction.View, AbilitySubject.SaleInvoice)
  @ApiOperation({
    summary: 'Online payment options of an invoice (defaults from settings).',
    operationId: 'obInvoiceGetPaymentOptions',
  })
  getOptions(@Param('id', ParseIntPipe) id: number) {
    return this.invoicePayments.getPaymentOptions(id);
  }

  @Put(':id/payment-options')
  @RequirePermission(SaleInvoiceAction.Edit, AbilitySubject.SaleInvoice)
  @ApiOperation({
    summary: 'Set the online payment options of an invoice.',
    operationId: 'obInvoiceUpdatePaymentOptions',
  })
  updateOptions(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: InvoicePaymentOptionsDto,
  ) {
    return this.invoicePayments.updatePaymentOptions(id, dto);
  }

  @Post(':id/share-link')
  // The live link lets anyone see and pay the invoice, so it needs Edit.
  @RequirePermission(SaleInvoiceAction.Edit, AbilitySubject.SaleInvoice)
  @ApiOperation({
    summary: 'Create (rotate) the public share link of an invoice.',
    operationId: 'obInvoiceCreateShareLink',
  })
  createShareLink(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateInvoiceShareLinkDto,
  ) {
    return this.invoicePayments.createShareLink(id, dto);
  }

  @Delete(':id/share-link')
  @RequirePermission(SaleInvoiceAction.Edit, AbilitySubject.SaleInvoice)
  @ApiOperation({
    summary: 'Revoke the public share link of an invoice.',
    operationId: 'obInvoiceRevokeShareLink',
  })
  revokeShareLink(@Param('id', ParseIntPipe) id: number) {
    return this.invoicePayments.revokeInvoiceShareLink(id);
  }
}

/**
 * Evenbooks M7a: provider webhooks. Public (the signature is the credential), not on the strict
 * auth throttle; the raw body is verified before anything is read.
 */
@Controller('ob/payments/webhooks')
@ApiTags('Evenbooks - Payments')
@PublicRoute()
export class ObPaymentsWebhookController {
  constructor(private readonly settlement: PaymentSettlementService) {}

  @Post(':provider')
  @HttpCode(200)
  @ApiParam({ name: 'provider', type: 'string' })
  @ApiOperation({
    summary: 'Receive a signed payment provider event.',
    operationId: 'obPaymentsWebhook',
  })
  async receive(
    @Param('provider') provider: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    const raw = req.rawBody
      ? req.rawBody
      : Buffer.from(
          typeof req.body === 'string' ? req.body : JSON.stringify(req.body),
        );
    return this.settlement.handleWebhook(provider, raw, req.headers);
  }
}

/** Evenbooks M7a: the test provider's checkout page API (test provider only). */
@Controller('ob/payments/test-checkout')
@ApiTags('Evenbooks - Payments')
@PublicRoute()
@AuthThrottle()
export class ObTestCheckoutController {
  constructor(private readonly testCheckout: TestCheckoutService) {}

  @Get(':providerRef')
  @ApiParam({ name: 'providerRef', type: 'string' })
  @ApiOperation({
    summary: 'Test checkout details.',
    operationId: 'obTestCheckoutView',
  })
  view(@Param('providerRef') providerRef: string) {
    return this.testCheckout.view(providerRef);
  }

  @Post(':providerRef/approve')
  @HttpCode(200)
  @ApiParam({ name: 'providerRef', type: 'string' })
  @ApiOperation({
    summary: 'Approve a test checkout (optionally for a different amount).',
    operationId: 'obTestCheckoutApprove',
  })
  approve(
    @Param('providerRef') providerRef: string,
    @Body() dto: TestCheckoutApproveDto,
  ) {
    return this.testCheckout.respond(
      providerRef,
      'approve',
      dto.amount,
      dto.currency,
    );
  }

  @Post(':providerRef/decline')
  @HttpCode(200)
  @ApiParam({ name: 'providerRef', type: 'string' })
  @ApiOperation({
    summary: 'Decline a test checkout.',
    operationId: 'obTestCheckoutDecline',
  })
  decline(@Param('providerRef') providerRef: string) {
    return this.testCheckout.respond(providerRef, 'decline');
  }
}
