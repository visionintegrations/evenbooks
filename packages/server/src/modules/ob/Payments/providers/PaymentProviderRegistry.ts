import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PaymentProvider } from './PaymentProvider';
import {
  assertTestProviderAllowed,
  TestPaymentProvider,
} from './TestPaymentProvider';

/**
 * Evenbooks M7a: the payment providers of this install. Only the test provider exists in M7a; the
 * Stripe adapter (M7c) registers here and is enabled only when its env keys are set.
 */
@Injectable()
export class PaymentProviderRegistry implements OnModuleInit {
  private readonly logger = new Logger('ObPayments');
  private readonly providers: PaymentProvider[];
  readonly test: TestPaymentProvider;

  constructor() {
    this.test = new TestPaymentProvider(process.env);
    this.providers = [this.test];
  }

  /** Refuses to boot when the test provider is switched on in production (no demo flag). */
  onModuleInit() {
    assertTestProviderAllowed(process.env);
    if (this.test.isEnabled()) {
      this.logger.warn(
        'Test payment provider is enabled: online payments are simulated, no money moves.',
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
