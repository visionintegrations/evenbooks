import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { StripePaymentService } from '@/modules/StripePayment/StripePaymentService';
import { PaymentProvider } from './PaymentProvider';
import { StripePaymentProvider } from './stripe.provider';
import {
  assertTestProviderAllowed,
  TestPaymentProvider,
} from './TestPaymentProvider';

/**
 * Evenbooks M7a/M7c: the payment providers of this install: the test provider, and the Stripe
 * adapter (M7c), which is enabled only when both upstream Stripe env keys are set.
 */
@Injectable()
export class PaymentProviderRegistry implements OnModuleInit {
  private readonly logger = new Logger('ObPayments');
  private readonly providers: PaymentProvider[];
  readonly test: TestPaymentProvider;
  readonly stripe: StripePaymentProvider;

  constructor(@Optional() stripeService?: StripePaymentService) {
    this.test = new TestPaymentProvider(process.env);
    // The upstream client is built from the same env key; read lazily so a disabled adapter never uses it.
    this.stripe = new StripePaymentProvider(() => {
      if (!stripeService) throw new Error('Stripe client unavailable');
      return stripeService.stripe;
    }, process.env);
    this.providers = [this.test, this.stripe];
  }

  /** Refuses to boot when the test provider is switched on in production (no demo flag). */
  onModuleInit() {
    assertTestProviderAllowed(process.env);
    if (this.test.isEnabled()) {
      this.logger.warn(
        'Test payment provider is enabled: online payments are simulated, no money moves.',
      );
    }
    if (this.stripe.isEnabled()) {
      this.logger.log(
        'Stripe payments are configured: webhook endpoint /api/ob/payments/webhooks/stripe.',
      );
    }
  }

  list(): PaymentProvider[] {
    return this.providers;
  }

  get(id: string): PaymentProvider | null {
    return this.providers.find((p) => p.id === id) ?? null;
  }

  /** An enabled provider by id, or null (unknown and disabled providers look the same). */
  enabled(id: string): PaymentProvider | null {
    const provider = this.get(id);
    return provider && provider.isEnabled() ? provider : null;
  }
}
