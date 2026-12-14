/**
 * Evenbooks M7a provider-neutral payment port. Everything after `verifyWebhook` is provider-free.
 * See docs/evenbooks/design/m7-portal-payments.md, key decision 1.
 */
export type PaymentMethod = 'card' | 'bank';

export const PAYMENT_METHODS: PaymentMethod[] = ['card', 'bank'];

export type ProviderEventType =
  | 'payment.succeeded'
  | 'payment.failed'
  | 'checkout.expired'
  | 'refund.succeeded'
  /** M7c: a refund that was pending failed or was canceled at the provider; the payment stands. */
  | 'refund.failed';

export const PROVIDER_EVENT_TYPES: ProviderEventType[] = [
  'payment.succeeded',
  'payment.failed',
  'checkout.expired',
  'refund.succeeded',
  'refund.failed',
];

export interface ProviderEvent {
  eventId: string;
  type: ProviderEventType;
  providerRef: string;
  amountMinor: number;
  currency: string;
  paidAt: string;
  feeMinor: number | null;
  method: PaymentMethod | null;
  /** M7c: the provider's refund id on `refund.succeeded` and `refund.failed` events. */
  refundId?: string | null;
  /**
   * M7d: the Evenbooks refund attempt id (`ob_refund_attempt` refund metadata), so a refund event
   * finds its refund row even before the provider's refund id is saved. Absent on refunds made
   * outside Evenbooks.
   */
  refundAttemptId?: string | null;
  /**
   * M7d: other provider references of the same payment (Stripe: the payment intent id), written as
   * extra webhook routes at settlement so refunds made in the provider dashboard find the intent.
   */
  altRefs?: string[];
}

/** M7d: the provider's processing fee of a settled payment. */
export interface ProviderFee {
  feeMinor: number;
  currency: string;
  /** The provider's id for the fee record (Stripe: the balance transaction). */
  ref: string | null;
}

export interface CreateCheckoutInput {
  intentRef: string;
  amountMinor: number;
  currency: string;
  methods: PaymentMethod[];
  description: string;
  returnUrl: string;
  cancelUrl: string;
  metadata: Record<string, string>;
  /** Base URL of the web app (the test provider's checkout page lives there). */
  checkoutBaseUrl: string;
}

export interface CreatedCheckout {
  providerRef: string;
  redirectUrl: string;
  expiresAt: Date;
}

export interface RefundInput {
  /** The checkout reference the payment was made on. */
  providerRef: string;
  amountMinor: number;
  currency: string;
  /** Carried on the provider refund so its webhook finds the intent (M7c). */
  metadata: Record<string, string>;
  /**
   * One id per refund request (set when the request starts). The provider's idempotency key
   * includes it: retries of one attempt return the same refund, while a new request after a
   * refused attempt is not answered with the stored refusal.
   */
  attemptId: string;
}

export type RefundStatus = 'pending' | 'succeeded';

export interface RefundResult {
  providerRefundId: string;
  /**
   * `succeeded` = the money is on its way back now; `pending` = a `refund.succeeded` event follows,
   * or a `refund.failed` event that puts the payment back.
   */
  status: RefundStatus;
}

export class WebhookSignatureError extends Error {}

/** The provider refused the refund (declined, already refunded, unknown payment). */
export class ProviderRefundError extends Error {}

export interface PaymentProvider {
  readonly id: string;
  readonly label: string;
  methods(): PaymentMethod[];
  isEnabled(): boolean;
  createCheckout(input: CreateCheckoutInput): Promise<CreatedCheckout>;
  cancelCheckout(providerRef: string): Promise<void>;
  /**
   * Throws WebhookSignatureError on a bad or missing signature. Returns null for a verified event
   * Evenbooks does not act on (another event type, or a checkout Evenbooks did not create).
   */
  verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): ProviderEvent | null;
  /** M7c/M7d: refund a settled payment, in full or in part. Throws ProviderRefundError. */
  refund(input: RefundInput): Promise<RefundResult>;
  /**
   * M7d, optional: the processing fee of a settled payment, for providers whose events carry none.
   * Returns null when it is not known (yet). Called outside any DB transaction; never throws.
   */
  lookupFee?(providerRef: string): Promise<ProviderFee | null>;
}
