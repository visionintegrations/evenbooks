import { randomBytes } from 'crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PublicCompanyService } from '@/modules/ob/TenantSuspension/PublicCompany.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import { ObPaymentRoute } from './models/ObPaymentRoute.model';
import { PaymentProviderRegistry } from './providers/PaymentProviderRegistry';
import {
  TEST_PROVIDER_ID,
  TEST_SIGNATURE_HEADER,
} from './providers/TestPaymentProvider';
import { PaymentSettlementService } from './PaymentSettlement.service';
import { PAYMENT_ERRORS } from './Payments.rules';
import {
  milliToMinor,
  milliToNumber,
  minorToMilli,
  toMilli,
} from './Payments.money';

/**
 * Evenbooks M7a: the test provider's checkout (`/pay/test/:providerRef` in the web app). Approve and
 * Decline make the server sign an event and deliver it through the normal webhook path; the
 * signed delivery is returned so tests can replay it (duplicates, parallel deliveries).
 * Only reachable while the test provider is enabled (never in production without the demo flag).
 */
@Injectable()
export class TestCheckoutService {
  constructor(
    private readonly registry: PaymentProviderRegistry,
    private readonly settlement: PaymentSettlementService,
    private readonly tenancyContext: TenancyContext,

    @Inject(ObPaymentIntent.name)
    private readonly intentModel: TenantModelProxy<typeof ObPaymentIntent>,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(ObPaymentRoute.name)
    private readonly routeModel: typeof ObPaymentRoute,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    private readonly company: PublicCompanyService,
  ) {}

  private notFound() {
    return new ServiceError(
      PAYMENT_ERRORS.INTENT_NOT_FOUND,
      'Checkout not found.',
      null,
      HttpStatus.NOT_FOUND,
    );
  }

  private async load(providerRef: string) {
    if (!this.registry.enabled(TEST_PROVIDER_ID)) throw this.notFound();
    const route =
      typeof providerRef === 'string' && providerRef.length <= 100
        ? await this.routeModel
            .query()
            .findOne({ provider: TEST_PROVIDER_ID, providerRef })
        : null;
    const tenant = route
      ? await this.tenantModel.query().findById(route.tenantId)
      : null;
    if (!route || !tenant) throw this.notFound();
    await this.company.enter(tenant, () => this.notFound());
    await this.settlement.actAsOrganizationOwner(tenant);
    const intent = await this.intentModel().query().findById(route.intentId);
    if (!intent) throw this.notFound();
    return intent;
  }

  async view(providerRef: string) {
    const intent = await this.load(providerRef);
    const invoice = await this.invoiceModel()
      .query()
      .findById(intent.invoiceId);
    const meta = await this.tenancyContext.getTenantMetadata();
    return {
      providerRef,
      status: intent.status,
      amount: milliToNumber(toMilli(intent.amount)),
      currencyCode: intent.currencyCode,
      method: intent.method ?? null,
      invoiceNo: invoice?.invoiceNo ?? null,
      organizationName: meta?.name ?? null,
    };
  }

  async respond(
    providerRef: string,
    outcome: 'approve' | 'decline',
    amount?: string,
    currency?: string,
    fee?: string,
  ) {
    const intent = await this.load(providerRef);
    if (intent.status !== 'pending') {
      throw new ServiceError(
        PAYMENT_ERRORS.CHECKOUT_NOT_OPEN,
        'This checkout is no longer open.',
        null,
        HttpStatus.CONFLICT,
      );
    }
    const amountMinor = amount
      ? milliToMinor(toMilli(amount), intent.currencyCode)
      : milliToMinor(toMilli(intent.amount), intent.currencyCode);
    const { body, signature } = this.registry.test.signEvent({
      id: `evt_${randomBytes(12).toString('base64url')}`,
      type: outcome === 'approve' ? 'payment.succeeded' : 'payment.failed',
      providerRef,
      amountMinor,
      // A different settlement currency simulates a provider paying out in another currency (R4).
      currency: currency ?? intent.currencyCode,
      paidAt: new Date().toISOString(),
      method: intent.method ?? 'card',
      // M7d: the simulated processing fee, in the settlement currency's minor units.
      ...(fee
        ? {
            feeMinor: milliToMinor(
              toMilli(fee),
              currency ?? intent.currencyCode,
            ),
          }
        : {}),
    });
    const result = await this.settlement.handleWebhook(
      TEST_PROVIDER_ID,
      Buffer.from(body),
      { [TEST_SIGNATURE_HEADER]: signature },
    );
    const after = await this.intentModel().query().findById(intent.id);
    return {
      status: after?.status ?? intent.status,
      amount: milliToNumber(minorToMilli(amountMinor, intent.currencyCode)),
      result: result.result,
      paymentReceivedId: after?.paymentReceivedId ?? null,
      delivery: {
        provider: TEST_PROVIDER_ID,
        signatureHeader: TEST_SIGNATURE_HEADER,
        signature,
        body,
      },
    };
  }

  /**
   * M7c: completes a test-provider refund the way a real provider does, with a signed
   * `refund.succeeded` (or `refund.failed`) event through the normal webhook path. Returns the signed delivery so tests
   * can replay it (a duplicate refund webhook must change nothing).
   */
  async deliverRefund(
    intent: ObPaymentIntent,
    refundId: string,
    amountMinor: number,
    type: 'refund.succeeded' | 'refund.failed' = 'refund.succeeded',
    refundAttemptId?: string | null,
  ) {
    const { body, signature } = this.registry.test.signEvent({
      id: `evt_${randomBytes(12).toString('base64url')}`,
      type,
      providerRef: intent.providerRef!,
      amountMinor,
      currency: intent.currencyCode,
      paidAt: new Date().toISOString(),
      refundId,
      ...(refundAttemptId ? { refundAttemptId } : {}),
    });
    const result = await this.settlement.handleWebhook(
      TEST_PROVIDER_ID,
      Buffer.from(body),
      { [TEST_SIGNATURE_HEADER]: signature },
    );
    return {
      result: result.result,
      provider: TEST_PROVIDER_ID,
      signatureHeader: TEST_SIGNATURE_HEADER,
      signature,
      body,
    };
  }

  /**
   * M7d: simulates a refund made in the provider's dashboard: a signed refund event with a new
   * refund id and no Evenbooks attempt id, delivered through the normal webhook path.
   */
  async providerRefund(
    providerRef: string,
    amount: string,
    outcome: 'succeed' | 'fail' = 'succeed',
  ) {
    const intent = await this.load(providerRef);
    let amountMinor: number;
    try {
      amountMinor = milliToMinor(toMilli(amount), intent.currencyCode);
    } catch {
      throw new ServiceError(
        'PAYMENT_REFUND_AMOUNT_INVALID',
        'Invalid refund amount.',
        null,
        HttpStatus.BAD_REQUEST,
      );
    }
    const refundId = `tr_${randomBytes(12).toString('base64url')}`;
    const delivery = await this.deliverRefund(
      intent,
      refundId,
      amountMinor,
      outcome === 'fail' ? 'refund.failed' : 'refund.succeeded',
    );
    const after = await this.intentModel().query().findById(intent.id);
    return {
      refundId,
      status: after?.status ?? intent.status,
      result: delivery.result,
      delivery,
    };
  }
}
