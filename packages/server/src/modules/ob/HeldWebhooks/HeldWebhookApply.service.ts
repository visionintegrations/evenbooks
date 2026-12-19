import { Injectable } from '@nestjs/common';
import { PlaidApplication } from '@/modules/BankingPlaid/PlaidApplication';
import { SetupPlaidItemTenantService } from '@/modules/BankingPlaid/command/SetupPlaidItemTenant.service';
import {
  HELD_PLAID_SOURCE,
  HeldPlaidWebhook,
} from '@/modules/BankingPlaid/types/BankingPlaid.types';
import {
  HELD_STRIPE_CHECKOUT_SOURCE,
  StripeCheckoutPayment,
  StripeWebhooksSubscriber,
} from '@/modules/StripePayment/subscribers/StripeWebhooksSubscriber';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { ClosingDateService } from '@/modules/ob/BooksClosing/ClosingDate.service';
import { postingDate } from '@/modules/ob/Payments/Payments.rules';
import {
  HELD_PAYMENT_SOURCE,
  HeldPaymentEvent,
  PaymentSettlementService,
} from '@/modules/ob/Payments/PaymentSettlement.service';
import { ObHeldWebhook } from '@/modules/ob/TenantSuspension/models/ObHeldWebhook.model';

/**
 * Applies one held event the way its webhook does. Applying a payment event
 * twice is safe: the company's own database records it with its posting.
 */
@Injectable()
export class HeldWebhookApplyService {
  constructor(
    private readonly settlement: PaymentSettlementService,
    private readonly stripeWebhooks: StripeWebhooksSubscriber,
    private readonly plaidTenant: SetupPlaidItemTenantService,
    private readonly plaid: PlaidApplication,
    private readonly tenancyContext: TenancyContext,
    private readonly closingDate: ClosingDateService,
  ) {}

  async apply(tenant: TenantModel, held: ObHeldWebhook): Promise<void> {
    const payload = JSON.parse(held.payload);

    if (held.source.startsWith(HELD_PAYMENT_SOURCE)) {
      const { intentId, event, payloadSha256 } = payload as HeldPaymentEvent;
      const provider = held.source.slice(HELD_PAYMENT_SOURCE.length);
      await this.settlement.actAsOrganizationOwner(tenant);
      await this.settlement.settleEvent(
        provider,
        intentId,
        event,
        payloadSha256,
      );
    } else if (held.source === HELD_STRIPE_CHECKOUT_SOURCE) {
      await this.stripeWebhooks.actAsActiveUser(tenant);
      await this.stripeWebhooks.postCheckoutPayment(
        payload as StripeCheckoutPayment,
        await this.paymentDate(held.occurredAt),
      );
    } else if (held.source === HELD_PLAID_SOURCE) {
      const { itemId, webhookType, webhookCode } = payload as HeldPlaidWebhook;
      await this.plaidTenant.setupPlaidTenant(itemId, () =>
        this.plaid.webhooks(itemId, webhookType, webhookCode),
      );
    } else {
      throw new Error('Unknown source of a held event');
    }
  }

  /** The day it was paid, or the first open day, as for other online payments. */
  private async paymentDate(occurredAt: Date): Promise<string> {
    const meta = await this.tenancyContext.getTenantMetadata();
    const { closingDate } = await this.closingDate.getClosingDate();
    const paidAt = new Date(occurredAt).toISOString();
    return postingDate(paidAt, meta?.timezone, closingDate).date;
  }
}
