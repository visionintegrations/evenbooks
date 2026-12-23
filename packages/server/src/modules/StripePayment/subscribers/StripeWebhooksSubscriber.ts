import { Inject, Injectable, Logger } from '@nestjs/common';
import { withoutPendingInvites } from '@/modules/ob/PendingInvites/pendingInvites';
import { OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { CreatePaymentReceiveStripePayment } from '../CreatePaymentReceivedStripePayment';
import {
  StripeCheckoutSessionCompletedEventPayload,
  StripeWebhookEventPayload,
} from '../StripePayment.types';
import { events } from '@/common/events/events';
import { PaymentIntegration } from '../models/PaymentIntegration.model';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { HeldWebhooksService } from '@/modules/ob/TenantSuspension/HeldWebhooks.service';

export const HELD_STRIPE_CHECKOUT_SOURCE = 'stripe_checkout';

/** A completed checkout of an invoice: what posting its payment needs. */
export interface StripeCheckoutPayment {
  saleInvoiceId: number;
  /** In cents. */
  amountMinor: number;
  stripeEventId: string;
  stripeCheckoutSessionId: string;
  stripePaymentIntentId: string | null;
}

@Injectable()
export class StripeWebhooksSubscriber {
  private readonly logger = new Logger(StripeWebhooksSubscriber.name);

  constructor(
    private readonly createPaymentReceiveStripePayment: CreatePaymentReceiveStripePayment,
    private readonly clsService: ClsService,

    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(PaymentIntegration.name)
    private readonly paymentIntegrationModel: TenantModelProxy<
      typeof PaymentIntegration
    >,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    private readonly heldWebhooks: HeldWebhooksService,
  ) {}

  /**
   * Handles the checkout session completed webhook event.
   * @param {StripeCheckoutSessionCompletedEventPayload} payload -
   */
  @OnEvent(events.stripeWebhooks.onCheckoutSessionCompleted, {
    suppressErrors: false,
  })
  async handleCheckoutSessionCompleted({
    event,
  }: StripeCheckoutSessionCompletedEventPayload): Promise<void> {
    const session = event.data.object;
    const {
      metadata,
      amount_total: amount,
      payment_intent: paymentIntent,
    } = session;
    if (!metadata?.tenantId || !metadata.saleInvoiceId) return;
    if (amount == null) {
      throw new Error('Stripe checkout session is missing the payment amount.');
    }

    const tenantId = parseInt(metadata.tenantId, 10);
    const saleInvoiceId = parseInt(metadata.saleInvoiceId, 10);

    const tenant = await this.tenantModel.query().findOne({ id: tenantId });
    if (!tenant) {
      // Evenbooks: the company was deleted, and its books with it. An error
      // would only make Stripe send the event again.
      this.logger.error(
        `Stripe event ${event.id} is for the deleted company ${tenantId}. Nothing was posted; check it in Stripe.`,
      );
      return;
    }

    const payment: StripeCheckoutPayment = {
      saleInvoiceId,
      amountMinor: amount,
      stripeEventId: event.id,
      stripeCheckoutSessionId: session.id,
      stripePaymentIntentId:
        typeof paymentIntent === 'string'
          ? paymentIntent
          : (paymentIntent?.id ?? null),
    };
    const held = await this.heldWebhooks.hold({
      tenantId: tenant.id,
      source: HELD_STRIPE_CHECKOUT_SOURCE,
      eventId: event.id,
      orderKey: `${HELD_STRIPE_CHECKOUT_SOURCE}:${session.id}`,
      occurredAt: new Date(event.created * 1000),
      payload: payment,
    });
    if (held) return;

    await this.actAsActiveUser(tenant);
    await this.postCheckoutPayment(payment);
  }

  /** Switches the context to the company and one of its active users. */
  async actAsActiveUser(tenant: TenantModel): Promise<void> {
    const user = await this.systemUserModel
      .query()
      .findOne({
        tenantId: tenant.id,
      })
      .modify('active')
      .modify(withoutPendingInvites)
      .throwIfNotFound();

    this.clsService.set('organizationId', tenant.organizationId);
    this.clsService.set('userId', user.id);
  }

  /** Posts the payment in the current company, once per checkout. */
  async postCheckoutPayment(
    { amountMinor, ...payment }: StripeCheckoutPayment,
    paymentDate?: string,
  ): Promise<void> {
    await this.createPaymentReceiveStripePayment.createPaymentReceived({
      ...payment,
      paidAmount: amountMinor / 100,
      paymentDate,
    });
  }

  /**
   * Handles the account updated.
   * @param {StripeWebhookEventPayload}
   */
  @OnEvent(events.stripeWebhooks.onAccountUpdated)
  async handleAccountUpdated({ event }: StripeWebhookEventPayload) {
    const { metadata } = event.data.object;
    const account = event.data.object;
    const tenantId = parseInt(metadata.tenantId, 10);

    if (!metadata?.paymentIntegrationId || !metadata.tenantId) return;

    // Find the tenant or throw not found error.
    await this.tenantModel.query().findById(tenantId).throwIfNotFound();

    // Check if the account capabilities are active
    if (account.capabilities.card_payments === 'active') {
      // Marks the payment method integration as active.
      await this.paymentIntegrationModel()
        .query()
        .findById(metadata?.paymentIntegrationId)
        .patch({
          active: true,
        });
    }
  }
}
