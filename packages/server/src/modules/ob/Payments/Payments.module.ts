import { Module } from '@nestjs/common';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { ObTenantSuspensionModule } from '@/modules/ob/TenantSuspension/TenantSuspension.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { PaymentsReceivedModule } from '@/modules/PaymentReceived/PaymentsReceived.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { ObActingUserModule } from '../ActingUser/ActingUser.module';
import { ObBankDepositsModule } from '../BankDeposits/BankDeposits.module';
import { ObVoidModule } from '../Void/Void.module';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import { ObPaymentEvent } from './models/ObPaymentEvent.model';
import { ObInvoicePaymentOptions } from './models/ObInvoicePaymentOptions.model';
import { ObPaymentRoute } from './models/ObPaymentRoute.model';
import { ObPaymentRefund } from './models/ObPaymentRefund.model';
import { ObPaymentFee } from './models/ObPaymentFee.model';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { RefundSettlementService } from './RefundSettlement.service';
import { PaymentFeeService } from './PaymentFee.service';
import { RefundedPaymentGuardSubscriber } from './RefundedPaymentGuard.subscriber';
import { VoidedOnlinePaymentSubscriber } from './VoidedOnlinePayment.subscriber';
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
import { ReconciliationLinksModule } from '@/modules/ob/BankFeed/ReconciliationLinks.module';

const models = [
  RegisterTenancyModel(ObPaymentIntent),
  RegisterTenancyModel(ObPaymentEvent),
  RegisterTenancyModel(ObInvoicePaymentOptions),
  RegisterTenancyModel(ObPaymentRefund),
  RegisterTenancyModel(ObPaymentFee),
  RegisterTenancyModel(AccountTransaction),
];

/**
 * Evenbooks M7a: online payments engine (provider port, test provider, intents, webhook ->
 * Payment Received). See docs/evenbooks/design/m7-portal-payments.md.
 */
@Module({
  imports: [
    TenancyModule,
    ObTenantSuspensionModule,
    ObActingUserModule,
    SettingsModule,
    LedgerModule,
    AuditLogsModule,
    PaymentsReceivedModule,
    ObBankDepositsModule,
    ObVoidModule,
    ReconciliationLinksModule,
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
    RefundSettlementService,
    PaymentFeeService,
    RefundedPaymentGuardSubscriber,
    VoidedOnlinePaymentSubscriber,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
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
