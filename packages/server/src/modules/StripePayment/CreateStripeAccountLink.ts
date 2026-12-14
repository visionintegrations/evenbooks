import { StripePaymentService } from './StripePaymentService';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { PaymentIntegration } from './models/PaymentIntegration.model';
import { TenantModelProxy } from '../System/models/TenantBaseModel';

@Injectable()
export class CreateStripeAccountLinkService {
  constructor(
    private readonly stripePaymentService: StripePaymentService,

    @Inject(PaymentIntegration.name)
    private readonly paymentIntegrationModel: TenantModelProxy<
      typeof PaymentIntegration
    >,
  ) {}

  /**
   * Creates a new Stripe account id.
   * @param {string} stripeAccountId - Stripe account id.
   */
  public async createAccountLink(stripeAccountId: string) {
    await this.assertAccountOfCompany(stripeAccountId);
    return this.stripePaymentService.createAccountLink(stripeAccountId);
  }

  /**
   * Creates a Stripe account session for the Connect embedded component.
   * @param {string} accountId - Stripe Connect account ID.
   */
  public async createAccountSession(accountId: string) {
    await this.assertAccountOfCompany(accountId);
    return this.stripePaymentService.createAccountSession(accountId);
  }

  /**
   * Evenbooks: only a Stripe account connected to the current company
   * (a row in its `payment_integrations`) may be used.
   * @param {string} accountId - Stripe Connect account ID.
   */
  private async assertAccountOfCompany(accountId: string) {
    const integration = accountId
      ? await this.paymentIntegrationModel()
          .query()
          .findOne({ service: 'Stripe', accountId })
      : null;

    if (!integration) {
      throw new ForbiddenException(
        'This Stripe account is not connected to this company.',
      );
    }
  }
}
