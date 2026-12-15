import { Injectable } from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { PaymentReceivedGLEntries } from '@/modules/PaymentReceived/commands/PaymentReceivedGLEntries';
import { BillPaymentGLEntries } from '@/modules/BillPayments/commands/BillPaymentGLEntries';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import {
  FX_SETTLEMENT_SOURCES,
  FxSettlementKind,
  siblingPaymentIds,
} from './fx-other-payments';
import { toIsoDate } from './fx-dates';
import { toUnits } from './fx-money';
import { enforceClosedPeriodRepostPolicy } from './fx-closed-period-policy';

type Rewriter = {
  rewritePaymentGLEntries: (
    id: number,
    trx?: Knex.Transaction,
  ) => Promise<void>;
};

/** Ledger reference type and closing-date lock group of each payment kind. */
const POSTING = {
  receive: {
    referenceType: 'PaymentReceive',
    lockGroup: TransactionsLockingGroup.Sales,
  },
  pay: {
    referenceType: 'BillPayment',
    lockGroup: TransactionsLockingGroup.Purchases,
  },
} as const;

/** Never swallow a failed re-post: it must fail the engine transaction. */
const RETHROW = { suppressErrors: false } as const;

/** Decimal places a posted amount is compared at (the engine stores fewer). */
const FULL_SCALE = 6;

const docIdsOf = (key: 'invoiceId' | 'billId', ...payments: any[]) =>
  payments.flatMap((p) => (p?.entries ?? []).map((e: any) => Number(e?.[key])));

/**
 * Evenbooks M8-FX R3: which payment of a foreign invoice or bill is the final
 * one (and takes the remaining home balance) depends on the other payments.
 * When a payment is created, edited or deleted, the GL of the other payments
 * on the same documents is written again so the relief stays exact and the
 * A/R or A/P of a fully settled document stays at 0.00 home. An invoice
 * write-off (or its cancel) re-posts all the invoice's payments for the same
 * reason.
 *
 * R14: applying or unapplying a credit note / vendor credit changes what
 * settles the document, so every payment on it is re-posted too.
 *
 * Closing date (R17): what happens when a re-post changes the posting of a
 * payment dated in a locked period is decided by
 * enforceClosedPeriodRepostPolicy (default: refused unless the closing date
 * is overridden). A re-post that leaves the posting unchanged is allowed.
 */
@Injectable()
export class FxSiblingPaymentsSubscriber {
  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly lockingGuard: TransactionsLockingGuard,
  ) {}

  /**
   * The engine's GL writers are not singletons (their tenant model proxies
   * make the dependency tree non-static), so `moduleRef.get` returns Nest's
   * prototype placeholder, which lacks their arrow-function methods. Resolve
   * a real instance instead; the tenant comes from CLS and the transaction is
   * passed explicitly.
   */
  private rewriter(kind: FxSettlementKind): Promise<Rewriter> {
    const token =
      kind === 'receive' ? PaymentReceivedGLEntries : BillPaymentGLEntries;
    return this.moduleRef.resolve<Rewriter>(
      token as any,
      ContextIdFactory.create(),
      { strict: false },
    );
  }

  /**
   * A payment's posted rows, as a comparable signature. Amounts are compared
   * at full stored precision (6 decimals), not rounded to cents, so a change
   * in a 3-decimal home currency is seen as a change.
   */
  private async postingSignature(
    knex: Knex | Knex.Transaction,
    kind: FxSettlementKind,
    paymentId: number,
  ): Promise<string> {
    const rows: Array<{ accountId: number; debit: unknown; credit: unknown }> =
      await knex('accounts_transactions')
        .where('reference_type', POSTING[kind].referenceType)
        .where('reference_id', paymentId)
        .select('account_id as accountId', 'debit', 'credit');
    return rows
      .map(
        (r) =>
          `${r.accountId}:${toUnits(r.debit, FULL_SCALE)}:${toUnits(r.credit, FULL_SCALE)}`,
      )
      .sort()
      .join('|');
  }

  private async paymentDate(
    knex: Knex | Knex.Transaction,
    kind: FxSettlementKind,
    paymentId: number,
  ): Promise<string | null> {
    const [row]: Array<{ date: unknown }> = await knex(
      FX_SETTLEMENT_SOURCES[kind].paymentsTable,
    )
      .whereIn('id', [paymentId])
      .select('payment_date as date');
    return row?.date ? toIsoDate(row.date) : null;
  }

  /**
   * Re-posts the GL of the other payments on the given documents
   * (paymentId 0 = all of them), inside the caller's transaction. Throws when
   * a changed posting falls in a locked period and the lock is not
   * overridden; the caller's transaction then rolls back the whole
   * operation. A missing transaction is an internal error: the re-post could
   * not be rolled back, so it is refused before anything is written.
   */
  async repostSiblings(
    kind: FxSettlementKind,
    paymentId: number,
    docIds: number[],
    trx: Knex.Transaction,
  ): Promise<number[]> {
    if (!trx) {
      throw new Error(
        "FX sibling re-post requires the caller's transaction (internal error).",
      );
    }
    const knex = trx;
    const siblings = await siblingPaymentIds(knex, kind, paymentId, docIds);
    if (siblings.length === 0) return siblings;
    const rewriter = await this.rewriter(kind);
    const { lockGroup } = POSTING[kind];
    for (const id of siblings) {
      const date = await this.paymentDate(knex, kind, id);
      const before = await this.postingSignature(knex, kind, id);
      await rewriter.rewritePaymentGLEntries(id, trx);
      const after = await this.postingSignature(knex, kind, id);
      // R17: the closed-period decision lives in fx-closed-period-policy.
      await enforceClosedPeriodRepostPolicy({
        date,
        changed: before !== after,
        lockGroup,
        lockingGuard: this.lockingGuard,
      });
    }
    return siblings;
  }

  @OnEvent(events.saleInvoice.onWrittenoff, RETHROW)
  async onInvoiceWrittenOff({ saleInvoiceId, saleInvoice, trx }: any) {
    await this.repostSiblings(
      'receive',
      0,
      [Number(saleInvoiceId ?? saleInvoice?.id)],
      trx,
    );
  }

  @OnEvent(events.saleInvoice.onWrittenoffCanceled, RETHROW)
  async onInvoiceWriteOffCanceled({ saleInvoice, trx }: any) {
    await this.repostSiblings('receive', 0, [Number(saleInvoice?.id)], trx);
  }

  @OnEvent(events.paymentReceive.onCreated, RETHROW)
  async onPaymentReceivedCreated({ paymentReceive, trx }: any) {
    await this.repostSiblings(
      'receive',
      paymentReceive?.id,
      docIdsOf('invoiceId', paymentReceive),
      trx,
    );
  }

  @OnEvent(events.paymentReceive.onEdited, RETHROW)
  async onPaymentReceivedEdited({
    paymentReceiveId,
    paymentReceive,
    oldPaymentReceive,
    trx,
  }: any) {
    await this.repostSiblings(
      'receive',
      paymentReceiveId ?? paymentReceive?.id,
      docIdsOf('invoiceId', paymentReceive, oldPaymentReceive),
      trx,
    );
  }

  @OnEvent(events.paymentReceive.onDeleted, RETHROW)
  async onPaymentReceivedDeleted({
    paymentReceiveId,
    oldPaymentReceive,
    trx,
  }: any) {
    await this.repostSiblings(
      'receive',
      paymentReceiveId,
      docIdsOf('invoiceId', oldPaymentReceive),
      trx,
    );
  }

  @OnEvent(events.billPayment.onCreated, RETHROW)
  async onBillPaymentCreated({ billPayment, trx }: any) {
    await this.repostSiblings(
      'pay',
      billPayment?.id,
      docIdsOf('billId', billPayment),
      trx,
    );
  }

  @OnEvent(events.billPayment.onEdited, RETHROW)
  async onBillPaymentEdited({
    billPaymentId,
    billPayment,
    oldBillPayment,
    trx,
  }: any) {
    await this.repostSiblings(
      'pay',
      billPaymentId ?? billPayment?.id,
      docIdsOf('billId', billPayment, oldBillPayment),
      trx,
    );
  }

  @OnEvent(events.billPayment.onDeleted, RETHROW)
  async onBillPaymentDeleted({ billPaymentId, oldBillPayment, trx }: any) {
    await this.repostSiblings(
      'pay',
      billPaymentId,
      docIdsOf('billId', oldBillPayment),
      trx,
    );
  }

  @OnEvent(events.creditNote.onApplyToInvoicesCreated, RETHROW)
  async onCreditNoteApplied({ creditNoteAppliedInvoices, trx }: any) {
    await this.repostSiblings(
      'receive',
      0,
      (creditNoteAppliedInvoices ?? []).map((a: any) => Number(a?.invoiceId)),
      trx,
    );
  }

  @OnEvent(events.creditNote.onApplyToInvoicesDeleted, RETHROW)
  async onCreditNoteUnapplied({ creditNoteAppliedToInvoice, trx }: any) {
    await this.repostSiblings(
      'receive',
      0,
      [Number(creditNoteAppliedToInvoice?.invoiceId)],
      trx,
    );
  }

  @OnEvent(events.vendorCredit.onApplyToInvoicesCreated, RETHROW)
  async onVendorCreditApplied({ vendorCreditAppliedBills, trx }: any) {
    await this.repostSiblings(
      'pay',
      0,
      (vendorCreditAppliedBills ?? []).map((a: any) => Number(a?.billId)),
      trx,
    );
  }

  @OnEvent(events.vendorCredit.onApplyToInvoicesDeleted, RETHROW)
  async onVendorCreditUnapplied({ oldCreditAppliedToBill, trx }: any) {
    await this.repostSiblings(
      'pay',
      0,
      [Number(oldCreditAppliedToBill?.billId)],
      trx,
    );
  }
}
