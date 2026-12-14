import type Stripe from 'stripe';
import {
  CreateCheckoutInput,
  CreatedCheckout,
  PAYMENT_METHODS,
  PaymentMethod,
  PaymentProvider,
  ProviderEvent,
  ProviderFee,
  ProviderRefundError,
  RefundInput,
  RefundResult,
  WebhookSignatureError,
} from './PaymentProvider';

export const STRIPE_PROVIDER_ID = 'stripe';
export const STRIPE_SIGNATURE_HEADER = 'stripe-signature';
/** Signed events older or newer than this are refused (Stripe's default replay window). */
const SIGNATURE_TOLERANCE_SECONDS = 300;
/** Stripe accepts 30 minutes to 24 hours. */
const CHECKOUT_TTL_MS = 60 * 60 * 1000;

type Env = Record<string, string | undefined>;

const filled = (v: string | undefined) => !!v && v.trim().length > 0;

/**
 * The adapter is on only when both upstream env keys are set (design decision 3): the API secret
 * key and the webhook signing secret. No Connect onboarding; one operator account per install.
 */
export function stripeProviderEnabled(env: Env): boolean {
  return (
    filled(env.STRIPE_PAYMENT_SECRET_KEY) &&
    filled(env.STRIPE_PAYMENT_WEBHOOKS_SECRET)
  );
}

const STRIPE_METHOD: Record<PaymentMethod, string> = {
  card: 'card',
  bank: 'us_bank_account',
};

// `refund.failed` is newer than the installed SDK's event type list, so it is matched as a string.
const REFUND_EVENT_TYPES: string[] = [
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.refund.updated',
];
/** Refund statuses after which the money stays with the merchant. */
const REFUND_FAILED_STATUSES = ['failed', 'canceled'];

/**
 * Evenbooks M7c: Stripe Checkout on the upstream Stripe client (`StripePaymentService.stripe`).
 *
 * - Checkout metadata carries `ob_intent_ref` and never `saleInvoiceId`, so the upstream
 *   `checkout.session.completed` subscriber returns early and cannot post a second payment.
 * - Card payments settle on `checkout.session.completed` (paid); ACH settles only on
 *   `checkout.session.async_payment_succeeded` and is pending until then.
 * - Refunds carry `ob_provider_ref` (the session id) and `ob_refund_attempt` (M7d) in their
 *   metadata, which is how the refund webhook finds the intent and the refund row. A pending
 *   refund that later fails or is canceled maps to `refund.failed`, which puts the payment back.
 * - M7d: refunds made in the Stripe dashboard have no such metadata; they map to the payment
 *   intent id, which settlement records as a second route (`altRefs` on the checkout event).
 * - M7d: checkout events carry no fee; `lookupFee` reads it from the charge's balance transaction.
 */
export class StripePaymentProvider implements PaymentProvider {
  readonly id = STRIPE_PROVIDER_ID;
  readonly label = 'Stripe';

  constructor(
    private readonly client: () => Stripe,
    private readonly env: Env,
    private readonly now: () => Date = () => new Date(),
  ) {}

  methods(): PaymentMethod[] {
    return [...PAYMENT_METHODS];
  }

  isEnabled(): boolean {
    return stripeProviderEnabled(this.env);
  }

  async createCheckout(input: CreateCheckoutInput): Promise<CreatedCheckout> {
    const expiresAt = new Date(this.now().getTime() + CHECKOUT_TTL_MS);
    const metadata = { ...input.metadata, ob_intent_ref: input.intentRef };
    const session = await this.client().checkout.sessions.create(
      {
        mode: 'payment',
        payment_method_types: input.methods.map(
          (m) => STRIPE_METHOD[m],
        ) as Stripe.Checkout.SessionCreateParams.PaymentMethodType[],
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: input.currency.toLowerCase(),
              unit_amount: input.amountMinor,
              product_data: { name: input.description },
            },
          },
        ],
        client_reference_id: input.intentRef,
        metadata,
        payment_intent_data: { metadata },
        success_url: input.returnUrl,
        cancel_url: input.cancelUrl,
        expires_at: Math.floor(expiresAt.getTime() / 1000),
      },
      { idempotencyKey: `ob_checkout_${input.intentRef}` },
    );
    if (!session.url) {
      throw new Error('Stripe returned a checkout session without a URL');
    }
    return { providerRef: session.id, redirectUrl: session.url, expiresAt };
  }

  async cancelCheckout(providerRef: string): Promise<void> {
    try {
      await this.client().checkout.sessions.expire(providerRef);
    } catch {
      // Already completed or expired: the intent status carries the cancel.
    }
  }

  verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): ProviderEvent | null {
    if (!this.isEnabled()) throw new WebhookSignatureError('Not configured');
    const raw = headers[STRIPE_SIGNATURE_HEADER];
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (!header) throw new WebhookSignatureError('Missing signature');
    let event: Stripe.Event;
    try {
      event = this.client().webhooks.constructEvent(
        rawBody,
        header,
        this.env.STRIPE_PAYMENT_WEBHOOKS_SECRET as string,
        SIGNATURE_TOLERANCE_SECONDS,
      );
    } catch {
      // Never echo Stripe's message: it can include the expected signature scheme details.
      throw new WebhookSignatureError('Bad signature');
    }
    return this.toProviderEvent(event);
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    if (!this.isEnabled()) throw new ProviderRefundError('Not configured');
    let refund: { id: string; status?: string | null };
    try {
      const client = this.client();
      const session = await client.checkout.sessions.retrieve(
        input.providerRef,
      );
      const paymentIntent =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id;
      if (!paymentIntent) {
        throw new ProviderRefundError('The checkout has no payment to refund');
      }
      refund = await client.refunds.create(
        {
          payment_intent: paymentIntent,
          amount: input.amountMinor,
          reason: 'requested_by_customer',
          metadata: {
            ...input.metadata,
            ob_provider_ref: input.providerRef,
          },
        },
        // Keyed per attempt: retries of one attempt return the same refund, while a new attempt
        // after a refusal is not answered with Stripe's stored error.
        { idempotencyKey: `ob_refund_${input.providerRef}_${input.attemptId}` },
      );
    } catch (e) {
      if (e instanceof ProviderRefundError) throw e;
      throw new ProviderRefundError('Stripe refused the refund');
    }
    if (refund.status === 'succeeded') {
      return { providerRefundId: refund.id, status: 'succeeded' };
    }
    if (refund.status === 'pending' || refund.status === 'requires_action') {
      return { providerRefundId: refund.id, status: 'pending' };
    }
    throw new ProviderRefundError(`Stripe refund ${refund.status}`);
  }

  private toProviderEvent(event: Stripe.Event): ProviderEvent | null {
    const obj = (event.data?.object ?? {}) as Record<string, any>;
    const paidAt = new Date(Number(event.created) * 1000).toISOString();

    if (event.type.startsWith('checkout.session.')) {
      // Only checkouts Evenbooks created; upstream invoice checkouts are left to upstream.
      if (!obj.metadata?.ob_intent_ref) return null;
      const bankOnly =
        Array.isArray(obj.payment_method_types) &&
        obj.payment_method_types.length > 0 &&
        obj.payment_method_types.every((m: string) => m === 'us_bank_account');
      let type: ProviderEvent['type'];
      let method: PaymentMethod | null = null;
      switch (event.type) {
        case 'checkout.session.completed':
          if (obj.payment_status !== 'paid') return null; // ACH: pending
          type = 'payment.succeeded';
          method = bankOnly ? 'bank' : 'card';
          break;
        case 'checkout.session.async_payment_succeeded':
          type = 'payment.succeeded';
          method = 'bank';
          break;
        case 'checkout.session.async_payment_failed':
          type = 'payment.failed';
          break;
        case 'checkout.session.expired':
          type = 'checkout.expired';
          break;
        default:
          return null;
      }
      return this.checked({
        eventId: event.id,
        type,
        providerRef: obj.id,
        amountMinor: obj.amount_total,
        currency: obj.currency,
        paidAt,
        feeMinor: null,
        method,
        ...(typeof obj.payment_intent === 'string' &&
        obj.payment_intent.length > 0 &&
        obj.payment_intent.length <= 100
          ? { altRefs: [obj.payment_intent] }
          : {}),
      });
    }

    if (REFUND_EVENT_TYPES.includes(event.type)) {
      if (obj.object !== 'refund') return null;
      let type: ProviderEvent['type'];
      if (obj.status === 'succeeded') type = 'refund.succeeded';
      else if (REFUND_FAILED_STATUSES.includes(obj.status))
        type = 'refund.failed';
      else return null; // pending or requires_action: an outcome event follows
      // Evenbooks refunds name the checkout session; dashboard refunds only have the payment intent.
      const providerRef =
        obj.metadata?.ob_provider_ref ||
        (typeof obj.payment_intent === 'string' ? obj.payment_intent : null);
      if (!providerRef) return null;
      const attempt = obj.metadata?.ob_refund_attempt;
      return this.checked({
        eventId: event.id,
        type,
        providerRef,
        amountMinor: obj.amount,
        currency: obj.currency,
        paidAt,
        feeMinor: null,
        method: null,
        refundId: obj.id,
        ...(typeof attempt === 'string' && /^[0-9a-f]{1,32}$/.test(attempt)
          ? { refundAttemptId: attempt }
          : {}),
      });
    }
    return null;
  }

  /**
   * M7d: the processing fee from the charge's balance transaction (expanded in one call). Null
   * when the charge or its balance transaction is not available yet, or Stripe errors: the fee is
   * then left for the user (`fee_status = 'unknown'`).
   */
  async lookupFee(providerRef: string): Promise<ProviderFee | null> {
    if (!this.isEnabled()) return null;
    try {
      const session = (await this.client().checkout.sessions.retrieve(
        providerRef,
        { expand: ['payment_intent.latest_charge.balance_transaction'] },
      )) as any;
      const txn = session?.payment_intent?.latest_charge?.balance_transaction;
      if (
        !txn ||
        typeof txn !== 'object' ||
        !Number.isSafeInteger(txn.fee) ||
        typeof txn.currency !== 'string'
      ) {
        return null;
      }
      return {
        feeMinor: txn.fee,
        currency: txn.currency.toUpperCase(),
        ref: typeof txn.id === 'string' ? txn.id.slice(0, 100) : null,
      };
    } catch {
      return null;
    }
  }

  private checked(e: ProviderEvent): ProviderEvent {
    const ok =
      typeof e.eventId === 'string' &&
      e.eventId.length > 0 &&
      e.eventId.length <= 100 &&
      typeof e.providerRef === 'string' &&
      e.providerRef.length > 0 &&
      e.providerRef.length <= 100 &&
      Number.isSafeInteger(e.amountMinor) &&
      typeof e.currency === 'string' &&
      /^[A-Za-z]{3}$/.test(e.currency) &&
      !Number.isNaN(Date.parse(e.paidAt));
    if (!ok) throw new WebhookSignatureError('Malformed event');
    return { ...e, currency: e.currency.toUpperCase() };
  }
}
