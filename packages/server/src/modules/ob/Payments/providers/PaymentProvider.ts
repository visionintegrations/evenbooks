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

export class WebhookSignatureError extends Error {}

export interface PaymentProvider {
  readonly id: string;
  readonly label: string;
  methods(): PaymentMethod[];
  isEnabled(): boolean;
  createCheckout(input: CreateCheckoutInput): Promise<CreatedCheckout>;
  cancelCheckout(providerRef: string): Promise<void>;
  /** Throws WebhookSignatureError on a bad or missing signature. */
  verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): ProviderEvent;
}
