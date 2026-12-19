import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { BankingPlaidModule } from '@/modules/BankingPlaid/BankingPlaid.module';
import { StripePaymentModule } from '@/modules/StripePayment/StripePayment.module';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { ObBooksClosingModule } from '@/modules/ob/BooksClosing/BooksClosing.module';
import { ObPaymentsModule } from '@/modules/ob/Payments/Payments.module';
import { ObTenantSuspensionModule } from '@/modules/ob/TenantSuspension/TenantSuspension.module';
import { HeldWebhookApplyService } from './HeldWebhookApply.service';
import { HeldWebhookReplayService } from './HeldWebhookReplay.service';
import { HeldWebhooksProcessor } from './HeldWebhooks.processor';
import {
  HeldWebhooksQueue,
  OB_HELD_WEBHOOKS_QUEUE,
} from './HeldWebhooksQueue.service';

/**
 * Evenbooks: applies the provider events that arrived while a company was
 * suspended. `HeldWebhooksService` stores them.
 */
@Module({
  imports: [
    TenancyModule,
    ObTenantSuspensionModule,
    ObBooksClosingModule,
    ObPaymentsModule,
    StripePaymentModule,
    BankingPlaidModule,
    BullModule.registerQueue({ name: OB_HELD_WEBHOOKS_QUEUE }),
  ],
  providers: [
    HeldWebhookApplyService,
    HeldWebhookReplayService,
    HeldWebhooksQueue,
    HeldWebhooksProcessor,
  ],
})
export class ObHeldWebhooksModule {}
