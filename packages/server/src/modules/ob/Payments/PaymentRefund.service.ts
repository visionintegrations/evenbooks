import { createHash, randomBytes } from 'crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import { ObPaymentRefund } from './models/ObPaymentRefund.model';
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
import { milliToDecimal, milliToMinor, toMilli } from './Payments.money';
import { PAYMENT_ERRORS } from './Payments.rules';
import { VoidDocumentService } from '../Void/VoidDocument.service';
import { VOID_DOCUMENTS_BY_TYPE } from '../Void/VoidDocuments.registry';
import {
  appendReviewReason,
  PAYMENT_VOIDED_REVIEW_REASON,
} from './VoidedOnlinePayment.subscriber';
import {
  REFUND_ERRORS,
  refundAmountMilli,
  RefundReviewReason,
  RefundRuleError,
  validateRefundAmount,
  validateRefundRequest,
} from './Payments.refund';

const REFUND_FAILED_REASON: RefundReviewReason = 'refund_failed';

const PAYMENT_VOID = VOID_DOCUMENTS_BY_TYPE.get('PaymentReceive')!;

const nowSql = () => moment().format('YYYY-MM-DD HH:mm:ss');

/**
 * Test provider only: how the simulated provider finishes a refund. `succeed` (default) delivers
 * `refund.succeeded` now; `fail` delivers `refund.failed`; `hold` leaves the refund pending so a
 * test can deliver the outcome later. Ignored for real providers.
 */
export type TestRefundOutcome = 'succeed' | 'fail' | 'hold';

export function refundView(r: ObPaymentRefund) {
  const num = (v: unknown) =>
    v === null || v === undefined
      ? 0
      : Number(milliToDecimal(toMilli(v as any)));
  return {
    id: r.id,
    intentId: r.intentId,
    paymentReceivedId: r.paymentReceivedId ?? null,
    amount: num(r.amount),
    creditPart: num(r.creditPart),
    appliedPart: num(r.appliedPart),
    currencyCode: r.currencyCode,
    status: r.status,
    kind: r.kind ?? null,
    providerRefundId: r.providerRefundId ?? null,
    refundDate: r.refundDate ? moment(r.refundDate).format('YYYY-MM-DD') : null,
    reason: r.reason ?? null,
    reviewReason: r.reviewReason ?? null,
    source: r.source,
    requestedBy: r.requestedBy ?? null,
    createdAt: r.createdAt ?? null,
    completedAt: r.completedAt ?? null,
  };
}

const AMOUNT_ERROR_STATUS: Record<string, HttpStatus> = {
  [REFUND_ERRORS.AMOUNT_INVALID]: HttpStatus.BAD_REQUEST,
};

/**
 * Evenbooks M7c/M7d: full and partial refunds of online payments.
 *
 * 1. Claim: lock the intent, check it is a settled payment and the amount fits the refundable
 *    balance (received minus refunded), insert the refund row (status `requested`, a new attempt
 *    id) and mark the intent `refunding` (one Evenbooks refund in flight per intent).
 * 2. Ask the provider, outside any DB transaction. A refusal puts the intent back to `succeeded`,
 *    flagged `refund_failed`.
 *    Each request is a new provider attempt (its own idempotency key), so a refused attempt is
 *    never replayed to a later request.
 * 3. The books change only when the provider confirms (`refund.succeeded`): the settlement service
 *    voids the Payment Received (A1, first refund of the whole amount), posts a refund document
 *    (any other refund), or, for a deposited payment, flags the intent (Q3).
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

    @Inject(ObPaymentRefund.name)
    private readonly refundModel: TenantModelProxy<typeof ObPaymentRefund>,

    private readonly voids: VoidDocumentService,
  ) {}

  async refund(
    intentId: number,
    opts: {
      testOutcome?: TestRefundOutcome;
      amount?: string;
      reason?: string;
      userId?: number | null;
    } = {},
  ) {
    const attemptId = randomBytes(8).toString('hex');
    const { intent, row, amountMilli } = await this.claim(
      intentId,
      attemptId,
      opts,
    );
    const provider = this.registry.enabled(intent.provider);
    const amountMinor = milliToMinor(amountMilli, intent.currencyCode);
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
        metadata: {
          ob_intent_ref: intent.publicRef,
          ob_refund_attempt: attemptId,
        },
        attemptId,
      });
    } catch (e) {
      // The provider was asked and failed: flag it like a refund.failed webhook. Not configured:
      // nothing was attempted, so only release the claim.
      await this.release(intent.id, row.id, !(e instanceof ServiceError));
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
    // saved, the refund events still find the row by its attempt id (M7d, D10).
    try {
      await this.refundModel()
        .query()
        .findById(row.id)
        .whereNull('providerRefundId')
        .patch({
          providerRefundId: result.providerRefundId,
          status: 'pending',
        } as any);
      await this.intentModel()
        .query()
        .findById(intent.id)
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
        refundAttemptId: attemptId,
      };
      // The money has already left the provider: a settlement failure must not fail the request.
      // The provider's refund webhook (retried until it succeeds) settles it.
      try {
        await this.settlement.settleEvent(
          intent.provider,
          intent.id,
          event,
          createHash('sha256').update(JSON.stringify(event)).digest('hex'),
        );
      } catch (e) {
        this.logger.error(
          `Could not settle ${intent.provider} refund ${result.providerRefundId} on intent ${intent.id} ` +
            `(the refund webhook settles it): ${e instanceof Error ? e.message : 'error'}`,
        );
      }
    } else if (
      intent.provider === TEST_PROVIDER_ID &&
      opts.testOutcome !== 'hold'
    ) {
      delivery = await this.testCheckout.deliverRefund(
        intent,
        result.providerRefundId,
        amountMinor,
        opts.testOutcome === 'fail' ? 'refund.failed' : 'refund.succeeded',
        attemptId,
      );
    }
    const after = await this.intentModel().query().findById(intent.id);
    const rowAfter = await this.refundModel().query().findById(row.id);
    return {
      data: intentView(after!, { providerEnabled: !!provider }),
      refund: {
        ...refundView(rowAfter ?? row),
        // `pending` until the provider confirms; then the row's final status.
        providerStatus: result.status,
      },
      ...(delivery ? { delivery } : {}),
    };
  }

  /** History of one intent's refunds, newest first. */
  async listRefunds(intentId: number) {
    const intent = await this.intentModel().query().findById(intentId);
    if (!intent) {
      throw new ServiceError(
        PAYMENT_ERRORS.INTENT_NOT_FOUND,
        'Payment not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    const rows = await this.refundModel()
      .query()
      .where({ intentId })
      .orderBy('id', 'desc');
    return { data: rows.map(refundView) };
  }

  /** Locks the intent, validates it and the amount, inserts the refund row, marks it `refunding`. */
  private claim(
    intentId: number,
    attemptId: string,
    opts: { amount?: string; reason?: string; userId?: number | null },
  ): Promise<{
    intent: ObPaymentIntent;
    row: ObPaymentRefund;
    amountMilli: number;
  }> {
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
      let amountMilli: number;
      try {
        validateRefundRequest(intent);
        const received = refundAmountMilli(intent);
        const refunded =
          intent.refundedAmount === null || intent.refundedAmount === undefined
            ? 0
            : toMilli(intent.refundedAmount);
        amountMilli = validateRefundAmount(
          opts.amount,
          received - refunded,
          intent.currencyCode,
        );
      } catch (e) {
        if (e instanceof RefundRuleError) {
          throw new ServiceError(
            e.code,
            REFUND_MESSAGES[e.code] ?? 'This payment cannot be refunded.',
            null,
            AMOUNT_ERROR_STATUS[e.code] ?? HttpStatus.CONFLICT,
          );
        }
        throw e;
      }
      const row = await this.refundModel()
        .query(trx)
        .insertAndFetch({
          intentId: intent.id,
          paymentReceivedId: intent.paymentReceivedId ?? null,
          provider: intent.provider,
          attemptId,
          amount: milliToDecimal(amountMilli),
          creditPart: '0.000',
          appliedPart: '0.000',
          currencyCode: intent.currencyCode,
          status: 'requested',
          reason: opts.reason?.slice(0, 500) || null,
          source: 'app',
          requestedBy: opts.userId ?? null,
        } as any);
      await this.intentModel()
        .query(trx)
        .findById(intent.id)
        .patch({ status: 'refunding', refundRequestedAt: nowSql() });
      return { intent, row, amountMilli };
    });
  }

  /**
   * The refund did not happen: the payment stands, so the intent goes back to `succeeded`. When the
   * provider was asked and failed (`flag`), it is flagged `refund_failed`, as the webhook does. When
   * its Payment Received was voided by hand meanwhile, the money is still at the provider, so it is
   * flagged for review too (VoidedOnlinePaymentSubscriber's reason).
   */
  private async release(intentId: number, rowId: number, flag: boolean) {
    await this.refundModel()
      .query()
      .findById(rowId)
      .whereIn('status', ['requested', 'pending'])
      .patch({
        status: 'failed',
        reviewReason: flag ? REFUND_FAILED_REASON : 'provider_unavailable',
        completedAt: nowSql(),
      } as any);
    const current = (await this.intentModel().query().findById(intentId)) as
      | ObPaymentIntent
      | undefined;
    const voided = current?.paymentReceivedId
      ? await this.voids.isVoided(PAYMENT_VOID, current.paymentReceivedId)
      : false;
    let reviewReason: string | null = flag ? REFUND_FAILED_REASON : null;
    if (voided) {
      reviewReason = appendReviewReason(
        reviewReason ?? (current?.needsReview ? current.reviewReason : null),
        PAYMENT_VOIDED_REVIEW_REASON,
      );
    }
    await this.intentModel()
      .query()
      .findById(intentId)
      .where('status', 'refunding')
      .patch({
        status: 'succeeded',
        refundRequestedAt: null,
        ...(reviewReason ? { needsReview: true, reviewReason } : {}),
      } as any);
  }
}

const REFUND_MESSAGES: Record<string, string> = {
  [REFUND_ERRORS.NOT_REFUNDABLE]:
    'Only a completed online payment can be refunded.',
  [REFUND_ERRORS.IN_PROGRESS]: 'A refund of this payment is already under way.',
  [REFUND_ERRORS.ALREADY_REFUNDED]: 'This payment has already been refunded.',
  [REFUND_ERRORS.AMOUNT_INVALID]:
    "Enter an amount above zero, in the currency's smallest unit.",
  [REFUND_ERRORS.EXCEEDS_BALANCE]:
    'The amount is more than what can still be refunded on this payment.',
};
