import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import type { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { ClosingDateService } from '../BooksClosing/ClosingDate.service';
import { VoidDocumentService } from '../Void/VoidDocument.service';
import { VOID_DOCUMENTS_BY_TYPE } from '../Void/VoidDocuments.registry';
import { unappliedMilli } from '../BankDeposits/BankDeposits.utils';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import { ObPaymentRefund } from './models/ObPaymentRefund.model';
import type { PaymentEventResult } from './models/ObPaymentEvent.model';
import type { ProviderEvent } from './providers/PaymentProvider';
import { isEngineRefusal } from './Payments.claim';
import {
  milliToDecimal,
  milliToNumber,
  minorToMilli,
  toMilli,
} from './Payments.money';
import { HeldPostingDate, postingDate } from './Payments.rules';
import {
  decideRefundEvent,
  RefundKind,
  RefundReviewReason,
  splitRefund,
} from './Payments.refund';

export const PAYMENT_REFUND_REFERENCE = 'ObPaymentRefund';
export const ONLINE_PAYMENT_AUDIT_SUBJECT = 'PaymentReceive';
export const ONLINE_PAYMENT_REFUND_AUDIT_ACTION = 'online_payment_refunded';
const PAYMENT_VOID = VOID_DOCUMENTS_BY_TYPE.get('PaymentReceive')!;
const REFUND_FAILED_REASON: RefundReviewReason = 'refund_failed';

export interface RefundOutcome {
  received: true;
  result: PaymentEventResult;
  paymentReceivedId?: number | null;
}

type MarkEvent = (r: PaymentEventResult, error?: string) => Promise<unknown>;

const nowSql = () => moment().format('YYYY-MM-DD HH:mm:ss');
const ymd = (d: unknown) => moment(d as any).format('YYYY-MM-DD');
const milliOf = (v: unknown) =>
  v === null || v === undefined || v === '' ? 0 : toMilli(v as any);

/** M7c: the A1 void of a refunded payment was refused (closed period, reconciled, ...). */
export class RefundVoidError extends Error {
  constructor(
    readonly original: unknown,
    readonly reason: RefundReviewReason,
  ) {
    super('engine refused to void the refunded payment');
  }
}

/**
 * Evenbooks M7d: settles refund events against `ob_payment_refunds` (design D6-D10). Runs inside
 * the settlement transaction, under the intent lock and the event claim.
 *
 * - `void`: the first refund of the whole amount voids the Payment Received through A1 (M7c).
 * - `document`: any other refund that fits posts Dr A/R / Cr the payment's deposit account
 *   (GL `ObPaymentRefund`), credit first, then the invoice reopens by the applied part.
 * - `none`: a deposited or voided payment, or an amount over the refundable balance: nothing is
 *   posted and the intent is flagged.
 */
@Injectable()
export class RefundSettlementService {
  private readonly logger = new Logger('ObPaymentsRefund');

  constructor(
    private readonly voids: VoidDocumentService,
    private readonly auditLog: AuditLogService,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly closingDate: ClosingDateService,
    private readonly tenancyContext: TenancyContext,
    private readonly cls: ClsService,

    @Inject(ObPaymentIntent.name)
    private readonly intentModel: TenantModelProxy<typeof ObPaymentIntent>,

    @Inject(ObPaymentRefund.name)
    private readonly refundModel: TenantModelProxy<typeof ObPaymentRefund>,

    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(AccountTransaction.name)
    private readonly transactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
  ) {}

  /** D10: the refund row of an event, by the provider's refund id, then by the attempt id. */
  async findRow(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
  ): Promise<ObPaymentRefund | undefined> {
    if (event.refundId) {
      const byId = await this.refundModel()
        .query(trx)
        .findOne({
          provider: intent.provider,
          providerRefundId: event.refundId,
        })
        .forUpdate();
      if (byId) return byId;
    }
    if (event.refundAttemptId) {
      const byAttempt = await this.refundModel()
        .query(trx)
        .findOne({ attemptId: event.refundAttemptId, intentId: intent.id })
        .forUpdate();
      if (byAttempt) return byAttempt;
    }
    return undefined;
  }

  /** A refund the provider reported that Evenbooks did not ask for (Stripe dashboard). */
  private insertProviderRow(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    amountMilli: number,
  ) {
    return this.refundModel()
      .query(trx)
      .insertAndFetch({
        intentId: intent.id,
        paymentReceivedId: intent.paymentReceivedId ?? null,
        provider: intent.provider,
        attemptId: null,
        providerRefundId: event.refundId ?? null,
        amount: milliToDecimal(Math.max(0, amountMilli)),
        creditPart: '0.000',
        appliedPart: '0.000',
        currencyCode: intent.currencyCode,
        status: 'pending',
        source: 'provider',
      } as any);
  }

  /**
   * `refund.succeeded`: decide the outcome (D6) and apply it. A held refund (`heldDate`) waits
   * while the day it would post on is in the future, also when that is the payment's own day.
   */
  async applySucceeded(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    markEvent: MarkEvent,
    heldDate?: HeldPostingDate,
  ): Promise<RefundOutcome> {
    const paymentId = intent.paymentReceivedId ?? null;
    const currencyMatches =
      event.currency.toUpperCase() === intent.currencyCode.toUpperCase();
    const eventMilli = currencyMatches
      ? minorToMilli(event.amountMinor, event.currency)
      : -1;
    let row = await this.findRow(trx, intent, event);
    const confirmed = await this.refundModel()
      .query(trx)
      .where({ intentId: intent.id, status: 'succeeded' })
      .whereNot('id', row?.id ?? 0);
    const receivedMilli = milliOf(intent.receivedAmount);
    const refundedMilli = milliOf(intent.refundedAmount);
    const decision = decideRefundEvent({
      status: intent.status,
      paymentReceivedId: paymentId,
      receivedMilli,
      refundedMilli,
      eventMilli,
      currencyMatches,
      deposited: paymentId ? await this.isDeposited(trx, paymentId) : false,
      paymentVoided: paymentId
        ? await this.voids.isVoided(PAYMENT_VOID, paymentId)
        : false,
      firstRefund: confirmed.length === 0,
      rowFinal:
        !!row && (row.status === 'succeeded' || row.status === 'failed'),
    });
    if (decision.action === 'ignore') {
      await markEvent('ignored', decision.reason);
      return { received: true, result: 'ignored' };
    }
    if (!row) {
      row = await this.insertProviderRow(trx, intent, event, eventMilli);
    }
    let kind: RefundKind = decision.kind;
    let reason: RefundReviewReason | null = decision.reason;
    let parts: Partial<ObPaymentRefund> = {};

    if (kind === 'void') {
      if (heldDate) {
        // The void reverses on the payment's day. If the payment is gone, the
        // void below refuses, and the refund is flagged for review.
        const payment = await this.paymentModel()
          .query(trx)
          .findById(paymentId!);
        if (payment) await heldDate(event.paidAt, ymd(payment.paymentDate));
      }
      try {
        await this.voids.voidDocument(
          PAYMENT_VOID,
          paymentId!,
          `Online payment refunded (${intent.provider}${event.refundId ? ` ${event.refundId}` : ''}).`,
          trx,
          { cause: 'provider_refund' },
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
      parts = {
        appliedPart: milliToDecimal(milliOf(intent.appliedAmount)),
        creditPart: milliToDecimal(
          receivedMilli - milliOf(intent.appliedAmount),
        ),
      };
    } else if (kind === 'document') {
      const posted = await this.postDocument(
        trx,
        intent,
        row,
        eventMilli,
        event,
        heldDate,
      );
      if ('reason' in posted) {
        kind = 'none';
        reason = posted.reason;
      } else {
        parts = posted;
      }
    }

    // Money that left the provider counts against the refundable balance, unless the event does
    // not fit it (drift: amount or currency mismatch).
    const counts = reason !== 'refund_amount_mismatch';
    const newRefunded = refundedMilli + (counts ? eventMilli : 0);
    await this.refundModel()
      .query(trx)
      .findById(row.id)
      .patch({
        ...parts,
        status: 'succeeded',
        kind,
        reviewReason: reason,
        providerRefundId: row.providerRefundId ?? event.refundId ?? null,
        paymentReceivedId: paymentId,
        completedAt: nowSql(),
      } as any);
    const full = counts && newRefunded >= receivedMilli;
    const inFlightDone =
      intent.status === 'refunding' &&
      !(await this.otherInFlight(trx, intent.id, row.id));
    await this.intentModel()
      .query(trx)
      .findById(intent.id)
      .patch({
        refundedAmount: milliToDecimal(newRefunded),
        ...(full
          ? {
              status: 'refunded',
              providerRefundId:
                event.refundId ?? intent.providerRefundId ?? null,
              refundedAt: nowSql(),
            }
          : inFlightDone
            ? { status: 'succeeded', refundRequestedAt: null }
            : {}),
        ...(reason ? { needsReview: true, reviewReason: reason } : {}),
      } as any);
    await markEvent(reason ? 'flagged' : 'posted', reason ?? undefined);
    await this.recordAudit(trx, intent, event, kind, reason, row.id);
    return {
      received: true,
      result: reason ? 'flagged' : 'posted',
      paymentReceivedId: paymentId,
    };
  }

  /** Another Evenbooks refund of this intent still waiting for the provider. */
  private async otherInFlight(
    trx: Knex.Transaction,
    intentId: number,
    rowId: number,
  ) {
    const other = await this.refundModel()
      .query(trx)
      .where({ intentId, source: 'app' })
      .whereIn('status', ['requested', 'pending'])
      .whereNot('id', rowId)
      .first();
    return !!other;
  }

  /**
   * D6: the refund document. Credit first (live unapplied credit of the payment minus earlier
   * refunds' credit parts), then the invoice's `payment_amount` drops by the applied part.
   */
  private async postDocument(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    row: ObPaymentRefund,
    amountMilli: number,
    event: ProviderEvent,
    heldDate?: HeldPostingDate,
  ): Promise<
    | {
        creditPart: string;
        appliedPart: string;
        depositAccountId: number;
        receivableAccountId: number;
        refundDate: string;
      }
    | { reason: RefundReviewReason }
  > {
    const payment = (await this.paymentModel()
      .query(trx)
      .findById(intent.paymentReceivedId!)
      .forUpdate()
      .withGraphFetched('entries')) as any;
    if (!payment) return { reason: 'refund_payment_voided' };
    const earlier = await this.refundModel()
      .query(trx)
      .where({
        paymentReceivedId: payment.id,
        kind: 'document',
        status: 'succeeded',
      })
      .whereNot('id', row.id);
    const earlierCredit = earlier.reduce(
      (a, r) => a + milliOf(r.creditPart),
      0,
    );
    const earlierApplied = earlier.reduce(
      (a, r) => a + milliOf(r.appliedPart),
      0,
    );
    const { creditMilli, appliedMilli } = splitRefund(
      amountMilli,
      unappliedMilli(payment) - earlierCredit,
    );
    if (appliedMilli > 0) {
      const entry = (payment.entries || []).find(
        (e: any) => e.invoiceId === intent.invoiceId,
      );
      const available = entry
        ? milliOf(entry.paymentAmount) - earlierApplied
        : 0;
      if (appliedMilli > available) return { reason: 'refund_credit_used' };
      const invoice = await this.invoiceModel()
        .query(trx)
        .findById(intent.invoiceId)
        .forUpdate();
      if (!invoice || milliOf(invoice.paymentAmount) < appliedMilli) {
        return { reason: 'refund_credit_used' };
      }
      await this.invoiceModel()
        .query(trx)
        .findById(intent.invoiceId)
        .patch({
          paymentAmount: milliToNumber(
            milliOf(invoice.paymentAmount) - appliedMilli,
          ),
        } as any);
    }
    const receivable = await this.receivableRow(trx, payment);
    const meta = await this.tenancyContext.getTenantMetadata();
    const closing = await this.closingDate.getClosingDate();
    const paymentDate = ymd(payment.paymentDate);
    let { date } = heldDate
      ? await heldDate(event.paidAt, paymentDate)
      : postingDate(event.paidAt, meta?.timezone, closing.closingDate);
    if (date < paymentDate) date = paymentDate;
    const common = {
      currencyCode: payment.currencyCode || intent.currencyCode,
      exchangeRate: 1,
      date,
      transactionType: PAYMENT_REFUND_REFERENCE,
      transactionId: row.id,
      transactionNumber: payment.paymentReceiveNo || undefined,
      referenceNumber: payment.referenceNo || undefined,
      userId: this.cls.get('userId') ?? undefined,
      branchId: payment.branchId ?? undefined,
      note: `Online payment refund (${intent.provider}${event.refundId ? ` ${event.refundId}` : ''})`,
    };
    const amount = milliToNumber(amountMilli);
    const entries: ILedgerEntry[] = [
      {
        ...common,
        debit: amount,
        credit: 0,
        accountId: receivable.accountId,
        accountNormal: receivable.accountNormal,
        contactId: payment.customerId,
        index: 1,
      },
      {
        ...common,
        debit: 0,
        credit: amount,
        accountId: payment.depositAccountId,
        accountNormal: 'debit',
        index: 2,
      },
    ];
    await this.ledgerStorage.commit(new Ledger(entries), trx);
    return {
      creditPart: milliToDecimal(creditMilli),
      appliedPart: milliToDecimal(appliedMilli),
      depositAccountId: payment.depositAccountId,
      receivableAccountId: receivable.accountId,
      refundDate: date,
    };
  }

  /** The A/R account the payment credited (its stored GL rows). */
  private async receivableRow(trx: Knex.Transaction, payment: any) {
    const rows = (await this.transactionModel()
      .query(trx)
      .where({ referenceType: 'PaymentReceive', referenceId: payment.id })
      .withGraphFetched('account')) as any[];
    const credits = rows.filter((r) => milliOf(r.credit) > 0);
    const ar =
      credits.find((r) => r.account?.accountType === 'accounts-receivable') ??
      credits.find((r) => r.accountId !== payment.depositAccountId);
    if (!ar) {
      throw new ServiceError(
        'PAYMENT_REFUND_LEDGER_MISSING',
        'The payment has no receivable ledger rows to refund against.',
        null,
        HttpStatus.CONFLICT,
      );
    }
    return {
      accountId: ar.accountId as number,
      accountNormal: (ar.account?.accountNormal as string) || 'debit',
    };
  }

  /**
   * `refund.failed`: the money never left. The row is marked failed; when it is the Evenbooks
   * refund in flight, the intent goes back to `succeeded`, flagged `refund_failed`.
   * An M7c refund with no row is matched by the saved refund id as before (409 while unsaved).
   */
  async applyFailed(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    markEvent: MarkEvent,
  ): Promise<RefundOutcome> {
    const row = await this.findRow(trx, intent, event);
    if (!row) return this.releaseLegacy(trx, intent, event, markEvent);
    if (row.status === 'succeeded' || row.status === 'failed') {
      await markEvent('ignored', 'refund already settled');
      return { received: true, result: 'ignored' };
    }
    await this.refundModel()
      .query(trx)
      .findById(row.id)
      .patch({
        status: 'failed',
        providerRefundId: row.providerRefundId ?? event.refundId ?? null,
        reviewReason: REFUND_FAILED_REASON,
        completedAt: nowSql(),
      } as any);
    if (
      row.source === 'app' &&
      intent.status === 'refunding' &&
      !(await this.otherInFlight(trx, intent.id, row.id))
    ) {
      await this.intentModel().query(trx).findById(intent.id).patch({
        status: 'succeeded',
        providerRefundId: null,
        refundRequestedAt: null,
        needsReview: true,
        reviewReason: REFUND_FAILED_REASON,
      });
    }
    await markEvent('flagged', REFUND_FAILED_REASON);
    this.logger.warn(
      `${intent.provider} refund ${event.refundId ?? row.id} of intent ${intent.id} failed; payment stands, flagged for review`,
    );
    return {
      received: true,
      result: 'flagged',
      paymentReceivedId: intent.paymentReceivedId ?? null,
    };
  }

  /** M7c behaviour for refunds requested before M7d (no row): matched by the saved refund id. */
  private async releaseLegacy(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    markEvent: MarkEvent,
  ): Promise<RefundOutcome> {
    if (intent.status !== 'refunding') {
      await markEvent('ignored', 'no refund in progress');
      return { received: true, result: 'ignored' };
    }
    if (event.refundId && !intent.providerRefundId && !event.refundAttemptId) {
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
    return {
      received: true,
      result: 'flagged',
      paymentReceivedId: intent.paymentReceivedId ?? null,
    };
  }

  /**
   * The A1 void of a full refund was refused, so the settlement transaction rolled back. In a
   * second transaction: the refund row is confirmed as `none` with the reason, and the intent is
   * marked refunded and flagged (the money has gone back). M7c `refund_void_failed` unchanged.
   */
  async recordVoidFailure(
    trx: Knex.Transaction,
    intentId: number,
    event: ProviderEvent,
    reason: RefundReviewReason,
  ): Promise<ObPaymentIntent | undefined> {
    const current = (await this.intentModel()
      .query(trx)
      .findById(intentId)
      .forUpdate()) as ObPaymentIntent | undefined;
    if (!current || current.status === 'refunded') return current;
    const amountMilli = minorToMilli(event.amountMinor, event.currency);
    let row = await this.findRow(trx, current, event);
    if (!row)
      row = await this.insertProviderRow(trx, current, event, amountMilli);
    await this.refundModel()
      .query(trx)
      .findById(row.id)
      .patch({
        status: 'succeeded',
        kind: 'none',
        reviewReason: reason,
        providerRefundId: row.providerRefundId ?? event.refundId ?? null,
        completedAt: nowSql(),
      } as any);
    await this.intentModel()
      .query(trx)
      .findById(intentId)
      .patch({
        status: 'refunded',
        refundedAmount: milliToDecimal(
          milliOf(current.refundedAmount) + amountMilli,
        ),
        providerRefundId: event.refundId ?? current.providerRefundId ?? null,
        refundedAt: nowSql(),
        needsReview: true,
        reviewReason: reason,
      } as any);
    return current;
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

  private recordAudit(
    trx: Knex.Transaction,
    intent: ObPaymentIntent,
    event: ProviderEvent,
    kind: RefundKind,
    reviewReason: string | null,
    refundRowId: number,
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
        refundRowId,
        amount: milliToDecimal(minorToMilli(event.amountMinor, event.currency)),
        kind,
        voided: kind === 'void',
        reviewReason,
      },
      trx,
    });
  }
}
