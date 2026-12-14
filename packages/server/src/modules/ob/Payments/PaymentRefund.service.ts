import { createHash, randomBytes } from 'crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import { PaymentProviderRegistry } from './providers/PaymentProviderRegistry';
import {
  ProviderEvent,
  ProviderRefundError,
  RefundResult,
} from './providers/PaymentProvider';
import { TEST_PROVIDER_ID } from './providers/TestPaymentProvider';
import { PaymentSettlementService } from './PaymentSettlement.service';
import { TestCheckoutService } from './TestCheckout.service';
import { intentView } from './InvoicePayments.service';
import { milliToMinor } from './Payments.money';
import { PAYMENT_ERRORS } from './Payments.rules';
import {
  REFUND_ERRORS,
  refundAmountMilli,
  RefundReviewReason,
  RefundRuleError,
  validateRefundRequest,
} from './Payments.refund';

const REFUND_FAILED_REASON: RefundReviewReason = 'refund_failed';

const nowSql = () => moment().format('YYYY-MM-DD HH:mm:ss');

/**
 * Test provider only: how the simulated provider finishes a refund. `succeed` (default) delivers
 * `refund.succeeded` now; `fail` delivers `refund.failed`; `hold` leaves the refund pending so a
 * test can deliver the outcome later. Ignored for real providers.
 */
export type TestRefundOutcome = 'succeed' | 'fail' | 'hold';

/**
 * Evenbooks M7c: full refunds of online payments.
 *
 * 1. Claim: lock the intent, check it is a settled payment, mark it `refunding` (one refund only).
 * 2. Ask the provider, outside any DB transaction. A refusal puts the intent back to `succeeded`,
 *    flagged `refund_failed`.
 *    Each request is a new provider attempt (its own idempotency key), so a refused attempt is
 *    never replayed to a later request.
 * 3. The books change only when the provider confirms (`refund.succeeded`): the settlement service
 *    voids the Payment Received (A1) or, for a deposited payment, flags the intent (Q3).
 *    A refund the provider confirms at once is settled now; the test provider confirms through a
 *    signed webhook delivery, which is returned so tests can replay it.
 * 4. A pending refund the provider later fails (`refund.failed`) puts the intent back to `succeeded`
 *    and flags it (`refund_failed`); the user can ask again.
 */
@Injectable()
export class PaymentRefundService {
  private readonly logger = new Logger('ObPaymentsRefund');

  constructor(
    private readonly registry: PaymentProviderRegistry,
    private readonly settlement: PaymentSettlementService,
    private readonly testCheckout: TestCheckoutService,
    private readonly uow: UnitOfWork,

    @Inject(ObPaymentIntent.name)
    private readonly intentModel: TenantModelProxy<typeof ObPaymentIntent>,
  ) {}

  async refund(
    intentId: number,
    opts: { testOutcome?: TestRefundOutcome } = {},
  ) {
    const intent = await this.claim(intentId);
    const attemptId = randomBytes(8).toString('hex');
    const provider = this.registry.enabled(intent.provider);
    const amountMinor = milliToMinor(
      refundAmountMilli(intent),
      intent.currencyCode,
    );
    let result: RefundResult;
    try {
      if (!provider) {
        throw new ServiceError(
          REFUND_ERRORS.PROVIDER_UNAVAILABLE,
          'The payment provider of this payment is not configured.',
          null,
          HttpStatus.CONFLICT,
        );
      }
      result = await provider.refund({
        providerRef: intent.providerRef!,
        amountMinor,
        currency: intent.currencyCode,
        metadata: { ob_intent_ref: intent.publicRef },
        attemptId,
      });
    } catch (e) {
      // The provider was asked and failed: flag it like a refund.failed webhook. Not configured:
      // nothing was attempted, so only release the claim.
      await this.release(intent.id, !(e instanceof ServiceError));
      if (e instanceof ServiceError) throw e;
      this.logger.warn(
        `Refund of intent ${intent.id} refused by ${intent.provider}: ${
          e instanceof ProviderRefundError ? e.message : 'error'
        }`,
      );
      throw new ServiceError(
        REFUND_ERRORS.PROVIDER_REFUSED,
        'The payment provider did not accept the refund.',
        null,
        HttpStatus.BAD_GATEWAY,
      );
    }
    // The provider has accepted the refund, so never fail the request here. If the id is not
    // saved, a refund.succeeded webhook still voids the payment; a refund.failed webhook is
    // answered 409 (retried by the provider) until an operator records the id (KNOWN_ISSUES M7c).
    try {
      await this.intentModel()
        .query()
        .findById(intent.id)
        .whereNull('providerRefundId')
        .patch({ providerRefundId: result.providerRefundId });
    } catch (e) {
      this.logger.error(
        `Could not save ${intent.provider} refund id ${result.providerRefundId} on intent ${intent.id} ` +
          `(left refunding): ${e instanceof Error ? e.message : 'error'}`,
      );
    }

    let delivery: unknown = undefined;
    if (result.status === 'succeeded') {
      const event: ProviderEvent = {
        eventId: `refund:${result.providerRefundId}`.slice(0, 100),
        type: 'refund.succeeded',
        providerRef: intent.providerRef!,
        amountMinor,
        currency: intent.currencyCode,
        paidAt: new Date().toISOString(),
        feeMinor: null,
        method: null,
        refundId: result.providerRefundId,
      };
      await this.settlement.settleEvent(
        intent.provider,
        intent.id,
        event,
        createHash('sha256').update(JSON.stringify(event)).digest('hex'),
      );
    } else if (
      intent.provider === TEST_PROVIDER_ID &&
      opts.testOutcome !== 'hold'
    ) {
      delivery = await this.testCheckout.deliverRefund(
        intent,
        result.providerRefundId,
        amountMinor,
        opts.testOutcome === 'fail' ? 'refund.failed' : 'refund.succeeded',
      );
    }
    const after = await this.intentModel().query().findById(intent.id);
    return {
      data: intentView(after!),
      refund: {
        providerRefundId: result.providerRefundId,
        status: result.status,
      },
      ...(delivery ? { delivery } : {}),
    };
  }

  /** Locks the intent, validates it, and marks it `refunding`. */
  private claim(intentId: number): Promise<ObPaymentIntent> {
    return this.uow.withTransaction(async (trx) => {
      const intent = await this.intentModel()
        .query(trx)
        .findById(intentId)
        .forUpdate();
      if (!intent) {
        throw new ServiceError(
          PAYMENT_ERRORS.INTENT_NOT_FOUND,
          'Payment not found.',
          null,
          HttpStatus.NOT_FOUND,
        );
      }
      try {
        validateRefundRequest(intent);
        refundAmountMilli(intent);
      } catch (e) {
        if (e instanceof RefundRuleError) {
          throw new ServiceError(
            e.code,
            REFUND_MESSAGES[e.code] ?? 'This payment cannot be refunded.',
            null,
            HttpStatus.CONFLICT,
          );
        }
        throw e;
      }
      await this.intentModel()
        .query(trx)
        .findById(intent.id)
        .patch({ status: 'refunding', refundRequestedAt: nowSql() });
      return intent;
    });
  }

  /**
   * The refund did not happen: the payment stands, so the intent goes back to `succeeded`. When the
   * provider was asked and failed (`flag`), it is flagged `refund_failed`, as the webhook does.
   */
  private async release(intentId: number, flag: boolean) {
    await this.intentModel()
      .query()
      .findById(intentId)
      .where('status', 'refunding')
      .patch({
        status: 'succeeded',
        refundRequestedAt: null,
        ...(flag
          ? { needsReview: true, reviewReason: REFUND_FAILED_REASON }
          : {}),
      });
  }
}

const REFUND_MESSAGES: Record<string, string> = {
  [REFUND_ERRORS.NOT_REFUNDABLE]:
    'Only a completed online payment can be refunded.',
  [REFUND_ERRORS.IN_PROGRESS]: 'A refund of this payment is already under way.',
  [REFUND_ERRORS.ALREADY_REFUNDED]: 'This payment has already been refunded.',
};
