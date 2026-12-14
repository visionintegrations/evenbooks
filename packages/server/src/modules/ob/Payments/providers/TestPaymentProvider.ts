import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import {
  CreateCheckoutInput,
  CreatedCheckout,
  PAYMENT_METHODS,
  PaymentMethod,
  PaymentProvider,
  PROVIDER_EVENT_TYPES,
  ProviderEvent,
  RefundInput,
  RefundResult,
  WebhookSignatureError,
} from './PaymentProvider';

export const TEST_PROVIDER_ID = 'test';
export const TEST_SIGNATURE_HEADER = 'x-ob-test-signature';
/** Signed events older or newer than this are refused (replay window). */
export const SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;
const CHECKOUT_TTL_MS = 60 * 60 * 1000;

type Env = Record<string, string | undefined>;

const isTrue = (v: string | undefined) => String(v).toLowerCase() === 'true';

/** The test provider is on only with OB_PAYMENTS_TEST_PROVIDER=true, and never in production without the demo flag. */
export function testProviderEnabled(env: Env): boolean {
  if (!isTrue(env.OB_PAYMENTS_TEST_PROVIDER)) return false;
  if (env.NODE_ENV === 'production') {
    return isTrue(env.OB_PAYMENTS_TEST_PROVIDER_ALLOW_PROD);
  }
  return true;
}

/** Boot check: refuse to start when the test provider is switched on in production. */
export function assertTestProviderAllowed(env: Env): void {
  if (
    isTrue(env.OB_PAYMENTS_TEST_PROVIDER) &&
    env.NODE_ENV === 'production' &&
    !isTrue(env.OB_PAYMENTS_TEST_PROVIDER_ALLOW_PROD)
  ) {
    throw new Error(
      'OB_PAYMENTS_TEST_PROVIDER=true is refused when NODE_ENV=production ' +
        '(set OB_PAYMENTS_TEST_PROVIDER_ALLOW_PROD=true only for a demo install).',
    );
  }
}

export interface TestEventBody {
  id: string;
  type: string;
  providerRef: string;
  amountMinor: number;
  currency: string;
  paidAt: string;
  method?: string | null;
  feeMinor?: number | null;
  refundId?: string | null;
  /** M7d: the Evenbooks refund attempt (absent on a simulated provider-started refund). */
  refundAttemptId?: string | null;
}

/**
 * Evenbooks M7a test provider: checkout is our own page `/pay/test/:providerRef`; its buttons make
 * the server sign an event with HMAC-SHA256 and deliver it to the normal webhook route.
 */
export class TestPaymentProvider implements PaymentProvider {
  readonly id = TEST_PROVIDER_ID;
  readonly label = 'Test payments (development)';
  private readonly secret: string;

  constructor(
    private readonly env: Env,
    secret?: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.secret =
      secret ||
      env.OB_PAYMENTS_TEST_WEBHOOK_SECRET ||
      randomBytes(32).toString('hex');
  }

  methods(): PaymentMethod[] {
    return [...PAYMENT_METHODS];
  }

  isEnabled(): boolean {
    return testProviderEnabled(this.env);
  }

  async createCheckout(input: CreateCheckoutInput): Promise<CreatedCheckout> {
    const providerRef = `tp_${randomBytes(18).toString('base64url')}`;
    const base = (input.checkoutBaseUrl || '').replace(/\/+$/, '');
    return {
      providerRef,
      redirectUrl: `${base}/pay/test/${providerRef}`,
      expiresAt: new Date(this.now().getTime() + CHECKOUT_TTL_MS),
    };
  }

  async cancelCheckout(): Promise<void> {
    // Nothing to cancel on the provider side; the intent status carries it.
  }

  /**
   * M7c: the simulated refund is always accepted and completes asynchronously: the caller delivers
   * a signed `refund.succeeded` (or `refund.failed`) event through the webhook route, exactly as a
   * real provider would.
   */
  async refund(input: RefundInput): Promise<RefundResult> {
    if (!input.providerRef || !Number.isSafeInteger(input.amountMinor)) {
      throw new Error('Invalid refund request');
    }
    return {
      providerRefundId: `tr_${randomBytes(12).toString('base64url')}`,
      status: 'pending',
    };
  }

  /** Signs an event body; returns the exact bytes and the signature header value. */
  signEvent(event: TestEventBody): { body: string; signature: string } {
    const body = JSON.stringify(event);
    const t = Math.floor(this.now().getTime() / 1000);
    const v1 = this.hmac(`${t}.${body}`);
    return { body, signature: `t=${t},v1=${v1}` };
  }

  verifyWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): ProviderEvent {
    const raw = headers[TEST_SIGNATURE_HEADER];
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (!header) throw new WebhookSignatureError('Missing signature');
    const parts = Object.fromEntries(
      header.split(',').map((p) => {
        const i = p.indexOf('=');
        return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
      }),
    );
    const t = Number(parts.t);
    if (!Number.isInteger(t) || !/^[0-9a-f]{64}$/.test(parts.v1 || '')) {
      throw new WebhookSignatureError('Malformed signature');
    }
    const body = rawBody.toString('utf8');
    const expected = Buffer.from(this.hmac(`${t}.${body}`), 'hex');
    const given = Buffer.from(parts.v1, 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new WebhookSignatureError('Bad signature');
    }
    if (Math.abs(this.now().getTime() - t * 1000) > SIGNATURE_TOLERANCE_MS) {
      throw new WebhookSignatureError('Signature timestamp outside tolerance');
    }
    let parsed: TestEventBody;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new WebhookSignatureError('Body is not JSON');
    }
    return this.toProviderEvent(parsed);
  }

  private toProviderEvent(e: TestEventBody): ProviderEvent {
    const ok =
      e &&
      typeof e.id === 'string' &&
      e.id.length > 0 &&
      e.id.length <= 100 &&
      PROVIDER_EVENT_TYPES.includes(e.type as any) &&
      typeof e.providerRef === 'string' &&
      e.providerRef.length > 0 &&
      e.providerRef.length <= 100 &&
      Number.isSafeInteger(e.amountMinor) &&
      typeof e.currency === 'string' &&
      /^[A-Za-z]{3}$/.test(e.currency) &&
      typeof e.paidAt === 'string' &&
      !Number.isNaN(Date.parse(e.paidAt));
    if (!ok) throw new WebhookSignatureError('Malformed event');
    const method = PAYMENT_METHODS.includes(e.method as PaymentMethod)
      ? (e.method as PaymentMethod)
      : null;
    return {
      eventId: e.id,
      type: e.type as ProviderEvent['type'],
      providerRef: e.providerRef,
      amountMinor: e.amountMinor,
      currency: e.currency.toUpperCase(),
      paidAt: e.paidAt,
      method,
      feeMinor: Number.isSafeInteger(e.feeMinor) ? e.feeMinor : null,
      ...(typeof e.refundId === 'string' && e.refundId.length <= 100
        ? { refundId: e.refundId }
        : {}),
      ...(typeof e.refundAttemptId === 'string' &&
      /^[0-9a-f]{1,32}$/.test(e.refundAttemptId)
        ? { refundAttemptId: e.refundAttemptId }
        : {}),
    };
  }

  private hmac(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('hex');
  }
}
