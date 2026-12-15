import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PaymentReceiveAction } from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { IPaymentMadeAction } from '@/modules/BillPayments/types/BillPayments.types';
import { FxPaymentsService } from './FxPayments.service';

const positiveId = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Evenbooks M8-FX slice 3: receive payment / pay bills helpers for foreign
 * currencies. Open documents per contact and currency, and the realized
 * gain/loss preview (same body as POST /payments-received or
 * /bill-payments; nothing is written).
 */
@Controller('ob/fx/payments')
@ApiTags('Evenbooks - Multi-currency')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObFxPaymentsController {
  constructor(private readonly payments: FxPaymentsService) {}

  @Get('received/open-invoices')
  @RequirePermission(PaymentReceiveAction.View, AbilitySubject.PaymentReceive)
  @ApiOperation({
    summary:
      'Open invoices of a customer (customer_id), optionally one currency (currency_code); each row has currency_code.',
  })
  openInvoices(@Query() query: Record<string, any>) {
    return this.payments.openDocuments(
      'receive',
      positiveId(query.customerId ?? query.customer_id),
      query.currencyCode ?? query.currency_code ?? null,
    );
  }

  @Get('paid/open-bills')
  @RequirePermission(IPaymentMadeAction.View, AbilitySubject.PaymentMade)
  @ApiOperation({
    summary:
      'Open bills of a vendor (vendor_id), optionally one currency (currency_code); each row has currency_code.',
  })
  openBills(@Query() query: Record<string, any>) {
    return this.payments.openDocuments(
      'pay',
      positiveId(query.vendorId ?? query.vendor_id),
      query.currencyCode ?? query.currency_code ?? null,
    );
  }

  @Post('received/preview')
  @RequirePermission(PaymentReceiveAction.Create, AbilitySubject.PaymentReceive)
  @ApiOperation({
    summary:
      'Realized exchange gain/loss a customer payment would post (no writes). Optional payment_id when editing.',
  })
  previewReceived(@Body() body: Record<string, any>) {
    return this.payments.preview(
      'receive',
      body,
      positiveId(body?.paymentId ?? body?.payment_id),
    );
  }

  @Post('paid/preview')
  @RequirePermission(IPaymentMadeAction.Create, AbilitySubject.PaymentMade)
  @ApiOperation({
    summary:
      'Realized exchange gain/loss a vendor payment would post (no writes). Optional payment_id when editing.',
  })
  previewPaid(@Body() body: Record<string, any>) {
    return this.payments.preview(
      'pay',
      body,
      positiveId(body?.paymentId ?? body?.payment_id),
    );
  }
}
