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
  | 'refund.succeeded';

export const PROVIDER_EVENT_TYPES: ProviderEventType[] = [
  'payment.succeeded',
  'payment.failed',
  'checkout.expired',
  'refund.succeeded',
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
  /** M7c: the provider's refund id on `refund.succeeded` events. */
  refundId?: string | null;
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
}

export type RefundStatus = 'pending' | 'succeeded';

export interface RefundResult {
  providerRefundId: string;
  /** `succeeded` = the money is on its way back now; `pending` = a `refund.succeeded` event follows. */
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
  /** M7c: refund a settled payment (full amount only in M7c). Throws ProviderRefundError. */
  refund(input: RefundInput): Promise<RefundResult>;
}
