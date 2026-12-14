import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { PaymentsReceivedModule } from '@/modules/PaymentReceived/PaymentsReceived.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { ObBankDepositsModule } from '../BankDeposits/BankDeposits.module';
import { ObVoidModule } from '../Void/Void.module';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import { ObPaymentEvent } from './models/ObPaymentEvent.model';
import { ObInvoicePaymentOptions } from './models/ObInvoicePaymentOptions.model';
import { ObPaymentRoute } from './models/ObPaymentRoute.model';
import { PaymentProviderRegistry } from './providers/PaymentProviderRegistry';
import { PaymentsSettingsService } from './PaymentsSettings.service';
import { InvoicePaymentsService } from './InvoicePayments.service';
import { PaymentSettlementService } from './PaymentSettlement.service';
import { TestCheckoutService } from './TestCheckout.service';
import { PaymentRefundService } from './PaymentRefund.service';
import { StripePaymentModule } from '@/modules/StripePayment/StripePayment.module';
import {
  ObInvoicePaymentsController,
  ObPaymentsController,
  ObPaymentsWebhookController,
  ObTestCheckoutController,
} from './Payments.controller';

const models = [
  RegisterTenancyModel(ObPaymentIntent),
  RegisterTenancyModel(ObPaymentEvent),
  RegisterTenancyModel(ObInvoicePaymentOptions),
];

/**
 * Evenbooks M7a: online payments engine (provider port, test provider, intents, webhook ->
 * Payment Received). See docs/evenbooks/design/m7-portal-payments.md.
 */
@Module({
  imports: [
    TenancyModule,
    SettingsModule,
    AuditLogsModule,
    PaymentsReceivedModule,
    ObBankDepositsModule,
    ObVoidModule,
    StripePaymentModule,
    ...models,
  ],
  controllers: [
    ObPaymentsController,
    ObInvoicePaymentsController,
    ObPaymentsWebhookController,
    ObTestCheckoutController,
  ],
  providers: [
    InjectSystemModel(PaymentLink),
    InjectSystemModel(ObPaymentRoute),
    PaymentProviderRegistry,
    PaymentsSettingsService,
    InvoicePaymentsService,
    PaymentSettlementService,
    TestCheckoutService,
    PaymentRefundService,
  ],
  exports: [
    InjectSystemModel(ObPaymentRoute),
    PaymentProviderRegistry,
    PaymentsSettingsService,
    InvoicePaymentsService,
    PaymentSettlementService,
    ObVoidModule,
    ...models,
  ],
})
export class ObPaymentsModule {}
