import { createHash } from 'crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { CreatePaymentReceivedService } from '@/modules/PaymentReceived/commands/CreatePaymentReceived.serivce';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { ClosingDateService } from '../BooksClosing/ClosingDate.service';
import { VoidDocumentService } from '../Void/VoidDocument.service';
import { VOID_DOCUMENTS_BY_TYPE } from '../Void/VoidDocuments.registry';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import {
  ObPaymentEvent,
  PaymentEventResult,
} from './models/ObPaymentEvent.model';
import { ObPaymentRoute } from './models/ObPaymentRoute.model';
import { PaymentProviderRegistry } from './providers/PaymentProviderRegistry';
import {
  ProviderEvent,
  WebhookSignatureError,
} from './providers/PaymentProvider';
import { PaymentsSettingsService } from './PaymentsSettings.service';
import {
  isDuplicateKeyError,
  isEngineRefusal,
  KeyedLock,
} from './Payments.claim';
import {
  milliToDecimal,
  milliToNumber,
  minorToMilli,
  toMilli,
} from './Payments.money';
import {
  allocateSettlement,
  PAYMENT_ERRORS,
  postingDate,
} from './Payments.rules';
import { decideRefundEvent, RefundReviewReason } from './Payments.refund';

export const WEBHOOK_BODY_LIMIT = 256 * 1024;
export const ONLINE_PAYMENT_AUDIT_SUBJECT = 'PaymentReceive';

export interface WebhookOutcome {
  received: true;
  result: PaymentEventResult | 'duplicate';
  paymentReceivedId?: number | null;
}

const nowSql = () => moment().format('YYYY-MM-DD HH:mm:ss');
const OPEN_STATUSES = ['created', 'pending'];
export const POSTING_FAILED_REASON = 'posting_failed';

/** The engine refused to create the Payment Received (closed period, validation, ...). */
class EnginePostingError extends Error {
  constructor(readonly original: unknown) {
    super('engine refused the payment');
  }
}

/** M7c: the A1 void of a refunded payment was refused (closed period, reconciled, ...). */
class RefundVoidError extends Error {
  constructor(
    readonly original: unknown,
    readonly reason: RefundReviewReason,
  ) {
    super('engine refused to void the refunded payment');
  }
}

const REFUND_FAILED_REASON: RefundReviewReason = 'refund_failed';

export const ONLINE_PAYMENT_REFUND_AUDIT_ACTION = 'online_payment_refunded';
const PAYMENT_VOID = VOID_DOCUMENTS_BY_TYPE.get('PaymentReceive')!;

const engineErrorText = (e: unknown): string => {
  const err = e as { errorType?: string; message?: string } | null;
  return [err?.errorType, err?.message].filter(Boolean).join(': ') || 'error';
};

/**
 * Evenbooks M7a: webhook -> verified provider event -> engine Payment Received, exactly once.
 *
 * Idempotency (design key decision 7): (1) unique (provider, provider_event_id) claim row inserted
 * in the same transaction as the Payment Received; (2) the intent row is locked FOR UPDATE and a
 * settled intent is never posted again, even for a different event id; (3) unique
 * payment_received_id on the intent. Concurrent deliveries of one checkout are also serialized
 * in-process so they do not starve the tenant connection pool.
 *
 * Actor (design Q6): the webhook runs as the organization's first active user (the owner), the
 * mechanism the upstream Stripe webhook uses; the intent row and the `Online payment` reference
 * mark the payment's source.
 */
@Injectable()
export class PaymentSettlementService {
  private readonly logger = new Logger('ObPaymentsWebhook');
  private readonly lock = new KeyedLock();

  constructor(
    private readonly registry: PaymentProviderRegistry,
    private readonly settings: PaymentsSettingsService,
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly tenancyContext: TenancyContext,
    private readonly createPaymentReceived: CreatePaymentReceivedService,
    private readonly closingDate: ClosingDateService,
    private readonly voids: VoidDocumentService,
    private readonly auditLog: AuditLogService,

    @Inject(ObPaymentIntent.name)
    private readonly intentModel: TenantModelProxy<typeof ObPaymentIntent>,

    @Inject(ObPaymentEvent.name)
    private readonly eventModel: TenantModelProxy<typeof ObPaymentEvent>,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(ObPaymentRoute.name)
    private readonly routeModel: typeof ObPaymentRoute,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
  ) {}

  /** Verifies and settles one webhook delivery. Bad signature -> 400; unknown provider -> 404. */
  async handleWebhook(
    providerId: string,
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<WebhookOutcome> {
    const provider = this.registry.enabled(providerId);
    if (!provider) {
      throw new ServiceError(
        PAYMENT_ERRORS.PROVIDER_NOT_FOUND,
        'Unknown payment provider.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    if (rawBody.length > WEBHOOK_BODY_LIMIT) {
      throw new ServiceError(
        'WEBHOOK_BODY_TOO_LARGE',
        'Webhook body too large.',
        null,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }
    let event: ProviderEvent | null;
    try {
      event = provider.verifyWebhook(rawBody, headers);
    } catch (e) {
      // Log only the reason: never the body or the signature.
      this.logger.warn(
        `Rejected ${provider.id} webhook: ${e instanceof WebhookSignatureError ? e.message : 'invalid'}`,
      );
      throw new ServiceError(
        'WEBHOOK_SIGNATURE_INVALID',
        'Invalid webhook signature.',
        null,
        HttpStatus.BAD_REQUEST,
      );
    }
    // Verified, but not an event Evenbooks acts on (another type, or a checkout it did not create).
    if (!event) return { received: true, result: 'ignored' };
    const route = await this.routeModel
      .query()
      .findOne({ provider: provider.id, providerRef: event.providerRef });
    const tenant = route
      ? await this.tenantModel.query().findById(route.tenantId)
      : null;
    if (!route || !tenant) {
      // Non-2xx so the provider retries: the route row may not be written yet, and a paid
      // checkout must never be acknowledged and lost.
      this.logger.error(
        `Unknown checkout reference in ${provider.id} event ${event.eventId}; asking the provider to retry`,
      );
      throw new ServiceError(
        'WEBHOOK_UNKNOWN_REF',
        'Unknown checkout reference.',
        null,
        HttpStatus.CONFLICT,
      );
    }
    await this.actAsOrganizationOwner(tenant);
    const sha = createHash('sha256').update(rawBody).digest('hex');
    return this.settleEvent(provider.id, route.intentId, event, sha);
  }

  /**
   * Settles an already verified event in the current tenant (M7c: a refund the provider confirmed
   * synchronously is settled this way, under a synthetic event id). Same lock and claim as a webhook.
   */
  settleEvent(
    providerId: string,
    intentId: number,
    event: ProviderEvent,
    payloadSha256: string,
  ): Promise<WebhookOutcome> {
    return this.lock.run(`${providerId}:${event.providerRef}`, () =>
      this.settle(providerId, intentId, event, payloadSha256),
    );
  }

  /** Switches CLS to the tenant and its first active user (design Q6). */
  async actAsOrganizationOwner(tenant: TenantModel) {
    const owner = await this.systemUserModel
      .query()
      .where({ tenantId: tenant.id })
      .modify('active')
      .orderBy('id', 'asc')
      .first();
    if (!owner) {
      throw new Error(
        `Organization ${tenant.organizationId} has no active user to post online payments as.`,
      );
    }
    this.cls.set('organizationId', tenant.organizationId);
    this.cls.set('userId', owner.id);
  }

  private async settle(
    provider: string,
    intentId: number,
    event: ProviderEvent,
    payloadSha256: string,
  ): Promise<WebhookOutcome> {
    try {
      return await this.settleInTransaction(
        provider,
        intentId,
        event,
        payloadSha256,
      );
    } catch (e) {
      if (e instanceof RefundVoidError) {
        return this.flagRefundFailure(
          provider,
          intentId,
          event,
          payloadSha256,
          e,
        );
      }
      if (!(e instanceof EnginePostingError)) throw e;
      return this.flagPostingFailure(
        provider,
        intentId,
        event,
        payloadSha256,
        e.original,
      );
    }
  }

  /**
   * The engine refused the posting, so everything rolled back. Record the event as flagged and put
   * the intent in the review queue in a second small transaction, then answer 2xx: the money is
   * visible for manual review instead of the provider retrying a 500 forever.
   */
  private async flagPostingFailure(
    provider: string,
    intentId: number,
    event: ProviderEvent,
    payloadSha256: string,
    original: unknown,
  ): Promise<WebhookOutcome> {
    const text = engineErrorText(original);
    this.logger.error(
      `Could not post ${provider} event ${event.eventId} (intent ${intentId}): ${text}; flagged for review`,
    );
    return this.uow.withTransaction(async (trx) => {
      try {
        await this.eventModel()
          .query(trx)
          .insert({
            provider,
            providerEventId: event.eventId,
            intentId,
            type: event.type,
            payloadSha256,
            result: 'flagged',
            error: `${POSTING_FAILED_REASON}: ${text}`.slice(0, 500),
            receivedAt: nowSql(),
          });
      } catch (e) {
        if (isDuplicateKeyError(e)) {
          return { received: true as const, result: 'duplicate' as const };
        }
        throw e;
      }
      const current = await this.intentModel()
        .query(trx)
        .findById(intentId)
        .forUpdate();
      // A concurrent delivery may have posted it meanwhile; never flag a settled intent, and
      // report (and record) what really happened.
      const settled = current as ObPaymentIntent | undefined;
      if (settled && settled.status === 'succeeded') {
        await this.eventModel()
          .query(trx)
          .where({ provider, providerEventId: event.eventId })
          .patch({ result: 'ignored' });
        return {
          received: true as const,
          result: 'ignored' as const,
          paymentReceivedId: settled.paymentReceivedId ?? null,
        };
      }
      await this.intentModel().query(trx).findById(intentId).patch({
        needsReview: true,
        reviewReason: POSTING_FAILED_REASON,
      });
      return { received: true as const, result: 'flagged' as const };
    });
  }

  private settleInTransaction(
    provider: string,
    intentId: number,
    event: ProviderEvent,
    payloadSha256: string,
  ): Promise<WebhookOutcome> {
    return this.uow.withTransaction(async (trx) => {
      // (1) The claim: a duplicate event id posts nothing.
      try {
        await this.eventModel().query(trx).insert({
          provider,
          providerEventId: event.eventId,
          intentId,
          type: event.type,
          payloadSha256,
          result: 'ignored',
          receivedAt: nowSql(),
        });
      } catch (e) {
        if (isDuplicateKeyError(e)) {
          return { received: true as const, result: 'duplicate' as const };
        }
        throw e;
      }
      const markEvent = async (result: PaymentEventResult, error?: string) => {
        await this.eventModel()
          .query(trx)
          .where({ provider, providerEventId: event.eventId })
          .patch({ result, error: error ?? null });
      };

      // (2) The intent lock.
      const intent = await this.intentModel()
        .query(trx)
        .findById(intentId)
        .forUpdate();
      if (!intent) {
        await markEvent('ignored', 'intent not found');
        return { received: true as const, result: 'ignored' as const };
      }

      if (
        event.type === 'payment.failed' ||
        event.type === 'checkout.expired'
      ) {
        // R7: failure posts nothing; only the status changes.
        if (OPEN_STATUSES.includes(intent.status)) {
          await this.intentModel()
            .query(trx)
            .findById(intent.id)
            .patch({
              status: event.type === 'payment.failed' ? 'failed' : 'expired',
              completedAt: nowSql(),
            });
        }
        await markEvent('ignored');
        return { received: true as const, result: 'ignored' as const };
      }
      if (event.type === 'refund.succeeded') {
        return this.applyRefund(trx, intent, event, markEvent);
      }
      if (event.type === 'refund.failed') {
        return this.releaseFailedRefund(trx, intent, event, markEvent);
      }
      if (event.type !== 'payment.succeeded') {
        await markEvent('ignored', 'unknown event type');
        return { received: true as const, result: 'ignored' as const };
      }
      // (3) A settled intent is never posted twice.
      if (intent.paymentReceivedId || intent.status === 'succeeded') {
        await markEvent('ignored', 'intent already settled');
        return { received: true as const, result: 'ignored' as const };
      }
      return this.postPayment(trx, intent, event, markEvent);
    });
  }

  /**
   * M7c (R6): a refund confirmed by the provider voids the Payment Received through A1 (reversing
   * rows, invoice reopens), in this transaction. A deposited payment is never voided: the intent is
   * marked refunded and flagged for review (Q3). Runs under the intent lock and the event claim.
   */
  private async applyRefund(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    markEvent: (r: PaymentEventResult, error?: string) => Promise<unknown>,
  ): Promise<WebhookOutcome> {
    const paymentId = intent.paymentReceivedId ?? null;
    const currencyMatches =
      event.currency.toUpperCase() === intent.currencyCode.toUpperCase();
    const decision = decideRefundEvent({
      status: intent.status,
      paymentReceivedId: paymentId,
      expectedMilli:
        intent.receivedAmount === null || intent.receivedAmount === undefined
          ? 0
          : toMilli(intent.receivedAmount),
      eventMilli: currencyMatches
        ? minorToMilli(event.amountMinor, event.currency)
        : -1,
      currencyMatches,
      deposited: paymentId ? await this.isDeposited(trx, paymentId) : false,
      paymentVoided: paymentId
        ? await this.voids.isVoided(PAYMENT_VOID, paymentId)
        : false,
    });
    if (decision.action === 'ignore') {
      await markEvent('ignored', decision.reason);
      return { received: true, result: 'ignored' };
    }
    const refundFields = {
      providerRefundId: event.refundId ?? intent.providerRefundId ?? null,
      refundedAt: nowSql(),
    };
    if (decision.action === 'flag') {
      // A partial refund leaves the payment standing: keep the status, only flag it.
      const status =
        decision.reason === 'refund_amount_mismatch'
          ? intent.status
          : 'refunded';
      await this.intentModel()
        .query(trx)
        .findById(intent.id)
        .patch({
          ...(status === 'refunded' ? refundFields : {}),
          status,
          needsReview: true,
          reviewReason: decision.reason,
        });
      await markEvent('flagged', decision.reason);
      await this.recordRefundAudit(trx, intent, event, decision.reason);
      return {
        received: true,
        result: 'flagged',
        paymentReceivedId: paymentId,
      };
    }
    try {
      await this.voids.voidDocument(
        PAYMENT_VOID,
        paymentId!,
        `Online payment refunded (${intent.provider}${event.refundId ? ` ${event.refundId}` : ''}).`,
        trx,
      );
    } catch (e) {
      if (isEngineRefusal(e)) {
        const type = (e as { errorType?: string }).errorType;
        throw new RefundVoidError(
          e,
          type === 'DOCUMENT_HAS_DEPENDANTS'
            ? 'refund_deposited'
            : 'refund_void_failed',
        );
      }
      throw e;
    }
    await this.intentModel()
      .query(trx)
      .findById(intent.id)
      .patch({ ...refundFields, status: 'refunded' });
    await markEvent('posted');
    await this.recordRefundAudit(trx, intent, event, null);
    return { received: true, result: 'posted', paymentReceivedId: paymentId };
  }

  /**
   * M7c: a pending refund failed or was canceled at the provider, so the money never left. The books
   * were not touched (they change only on `refund.succeeded`): put the intent back to `succeeded`,
   * so it can be refunded again, and flag it for review. Only the refund attempt in flight is
   * released: a late failure of an earlier attempt, or one for an intent that is not `refunding`,
   * changes nothing. Runs under the intent lock and the event claim (duplicates are no-ops). An
   * event that arrives before the refund id is saved is answered 409 with the claim rolled back,
   * so the provider retries it.
   */
  private async releaseFailedRefund(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    markEvent: (r: PaymentEventResult, error?: string) => Promise<unknown>,
  ): Promise<WebhookOutcome> {
    if (intent.status !== 'refunding') {
      await markEvent('ignored', 'no refund in progress');
      return { received: true, result: 'ignored' };
    }
    if (event.refundId && !intent.providerRefundId) {
      // The refund request has not saved the provider's refund id yet (or failed to). Throwing
      // here rolls back the claim row, so the provider's redelivery is processed, not answered
      // as a duplicate; acknowledging it would leave the intent `refunding` for good.
      this.logger.warn(
        `${intent.provider} refund ${event.refundId} of intent ${intent.id} failed before its id was saved; asking the provider to retry`,
      );
      throw new ServiceError(
        'WEBHOOK_REFUND_NOT_READY',
        'The refund is not recorded yet; retry later.',
        null,
        HttpStatus.CONFLICT,
      );
    }
    if (!event.refundId || event.refundId !== intent.providerRefundId) {
      await markEvent('ignored', 'not the refund in progress');
      return { received: true, result: 'ignored' };
    }
    await this.intentModel()
      .query(trx)
      .findById(intent.id)
      .whereIn('status', ['refunding'])
      .patch({
        status: 'succeeded',
        providerRefundId: null,
        refundRequestedAt: null,
        needsReview: true,
        reviewReason: REFUND_FAILED_REASON,
      });
    await markEvent('flagged', REFUND_FAILED_REASON);
    this.logger.warn(
      `${intent.provider} refund ${event.refundId} of intent ${intent.id} failed; payment stands, flagged for review`,
    );
    return {
      received: true,
      result: 'flagged',
      paymentReceivedId: intent.paymentReceivedId ?? null,
    };
  }

  /** A5: the payment is held by a live bank deposit line. */
  private async isDeposited(
    trx: Knex.Transaction,
    paymentId: number,
  ): Promise<boolean> {
    try {
      const row = await trx('obBankDepositLines')
        .where('activeSourceKey', `payment_received:${paymentId}`)
        .first('id');
      return !!row;
    } catch (e) {
      const code =
        (e as { code?: string })?.code ??
        (e as { nativeError?: { code?: string } })?.nativeError?.code;
      if (code === 'ER_NO_SUCH_TABLE') return false;
      throw e;
    }
  }

  private recordRefundAudit(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    reviewReason: string | null,
  ) {
    return this.auditLog.record({
      action: ONLINE_PAYMENT_REFUND_AUDIT_ACTION,
      subject: ONLINE_PAYMENT_AUDIT_SUBJECT,
      subjectId: intent.paymentReceivedId ?? null,
      metadata: {
        source: 'online_payment',
        provider: intent.provider,
        intentId: intent.id,
        invoiceId: intent.invoiceId,
        refundId: event.refundId ?? null,
        amount: milliToDecimal(minorToMilli(event.amountMinor, event.currency)),
        voided: reviewReason === null,
        reviewReason,
      },
      trx,
    });
  }

  /**
   * The A1 void was refused, so everything rolled back. Record the event as flagged and mark the
   * intent refunded and in the review queue (the money has gone back), then answer 2xx.
   */
  private async flagRefundFailure(
    provider: string,
    intentId: number,
    event: ProviderEvent,
    payloadSha256: string,
    failure: RefundVoidError,
  ): Promise<WebhookOutcome> {
    const text = engineErrorText(failure.original);
    this.logger.error(
      `Could not void the refunded payment of intent ${intentId} (${provider} event ${event.eventId}): ${text}; flagged for review`,
    );
    return this.uow.withTransaction(async (trx) => {
      try {
        await this.eventModel()
          .query(trx)
          .insert({
            provider,
            providerEventId: event.eventId,
            intentId,
            type: event.type,
            payloadSha256,
            result: 'flagged',
            error: `${failure.reason}: ${text}`.slice(0, 500),
            receivedAt: nowSql(),
          });
      } catch (e) {
        if (isDuplicateKeyError(e)) {
          return { received: true as const, result: 'duplicate' as const };
        }
        throw e;
      }
      const current = (await this.intentModel()
        .query(trx)
        .findById(intentId)
        .forUpdate()) as ObPaymentIntent | undefined;
      if (current && current.status !== 'refunded') {
        await this.intentModel()
          .query(trx)
          .findById(intentId)
          .patch({
            status: 'refunded',
            providerRefundId:
              event.refundId ?? current.providerRefundId ?? null,
            refundedAt: nowSql(),
            needsReview: true,
            reviewReason: failure.reason,
          });
      }
      return {
        received: true as const,
        result: 'flagged' as const,
        paymentReceivedId: current?.paymentReceivedId ?? null,
      };
    });
  }

  private async postPayment(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    markEvent: (r: PaymentEventResult, error?: string) => Promise<unknown>,
  ): Promise<WebhookOutcome> {
    const invoice = await this.invoiceModel()
      .query(trx)
      .findById(intent.invoiceId);
    const currencyMatches =
      event.currency.toUpperCase() === intent.currencyCode.toUpperCase();
    const voided =
      !invoice ||
      (await this.voids.isVoided(
        { type: 'SaleInvoice' } as any,
        intent.invoiceId,
      ));
    const settlement = allocateSettlement({
      receivedMilli: currencyMatches
        ? minorToMilli(event.amountMinor, event.currency)
        : 0,
      balanceMilli: invoice ? toMilli(invoice.dueAmount) : 0,
      intentAmountMilli: toMilli(intent.amount),
      currencyMatches,
      invoiceVoided: voided,
    });
    const reason = settlement.reasons.join(',') || null;

    if (!settlement.post) {
      await this.intentModel().query(trx).findById(intent.id).patch({
        needsReview: true,
        reviewReason: reason,
      });
      await markEvent('flagged', reason ?? undefined);
      return { received: true, result: 'flagged' };
    }

    const received = settlement.appliedMilli + settlement.creditMilli;
    const meta = await this.tenancyContext.getTenantMetadata();
    const closing = await this.closingDate.getClosingDate();
    const { date, originalDate } = postingDate(
      event.paidAt,
      meta?.timezone,
      closing.closingDate,
    );
    const methodLabel =
      (event.method ?? intent.method) === 'bank' ? 'bank transfer' : 'card';
    const notes = [`Paid online by ${methodLabel} (${intent.provider}).`];
    if (originalDate) {
      notes.push(
        `Paid on ${originalDate}; posted on the first day after the closing date.`,
      );
    }
    if (settlement.creditMilli > 0) {
      notes.push(
        `${milliToDecimal(settlement.creditMilli)} left as customer credit.`,
      );
    }
    const depositAccountId = await this.settings.depositAccountId(trx);
    let payment: { id: number };
    try {
      payment = await this.createPaymentReceived.createPaymentReceived(
        {
          customerId: intent.customerId,
          paymentDate: date,
          amount: milliToNumber(received),
          exchangeRate: 1,
          referenceNo: `Online payment ${intent.publicRef.slice(0, 8)}`,
          statement: notes.join(' '),
          depositAccountId,
          branchId: invoice?.branchId,
          // No entries (voided invoice, overpayment): the whole amount is customer credit.
          entries:
            settlement.appliedMilli > 0
              ? [
                  {
                    invoiceId: intent.invoiceId,
                    paymentAmount: milliToNumber(settlement.appliedMilli),
                  },
                ]
              : [],
        } as any,
        trx,
      );
    } catch (e) {
      // Only a business-rule refusal is flagged; deadlocks, timeouts and lost connections go out
      // raw so the webhook answers 5xx and the provider retries.
      if (isEngineRefusal(e)) throw new EnginePostingError(e);
      throw e;
    }
    await this.intentModel()
      .query(trx)
      .findById(intent.id)
      .patch({
        status: 'succeeded',
        method: event.method ?? intent.method ?? null,
        receivedAmount: milliToDecimal(received),
        appliedAmount: milliToDecimal(settlement.appliedMilli),
        feeAmount:
          event.feeMinor !== null
            ? milliToDecimal(minorToMilli(event.feeMinor, event.currency))
            : null,
        paymentReceivedId: payment.id,
        needsReview: settlement.reasons.length > 0,
        reviewReason: reason,
        completedAt: nowSql(),
      });
    const result: PaymentEventResult = settlement.reasons.length
      ? 'flagged'
      : 'posted';
    await markEvent(result, reason ?? undefined);
    await this.auditLog.record({
      action: 'online_payment_received',
      subject: ONLINE_PAYMENT_AUDIT_SUBJECT,
      subjectId: payment.id,
      metadata: {
        source: 'online_payment',
        provider: intent.provider,
        intentId: intent.id,
        invoiceId: intent.invoiceId,
        amount: milliToDecimal(received),
        applied: milliToDecimal(settlement.appliedMilli),
        reviewReason: reason,
      },
      trx,
    });
    return { received: true, result, paymentReceivedId: payment.id };
  }
}
