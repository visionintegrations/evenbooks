import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ObRecurringRun } from './models/ObRecurringRun.model';
import { PendingRun, pendingRunStore } from './RecurringRun.context';
import {
  RecurringError,
  recurringError,
  type RecurringTxnType,
} from './RecurringTransactions.types';
import { TXN_ENGINE } from './TxnEngineBindings';

interface CreatedPayload {
  trx?: Knex.Transaction;
  [key: string]: unknown;
}

/**
 * Evenbooks B4: records a template's generated transaction inside the engine's create transaction.
 * The (template, occurrence) unique key makes a second create of the same occurrence fail and roll back,
 * whichever worker or request made it. `suppressErrors: false` lets that failure reach the engine.
 */
@Injectable()
export class RecurringRunsSubscriber {
  constructor(
    @Inject(ObRecurringRun.name)
    private readonly runModel: TenantModelProxy<typeof ObRecurringRun>,
  ) {}

  async record(type: RecurringTxnType, payload: CreatedPayload) {
    const pending = pendingRunStore.getStore();
    if (!pending || pending.txnId || pending.txnType !== type) return;
    const txnId = Number(TXN_ENGINE[type].idFromEvent(payload));
    // Never let a template's transaction commit without its run row: throwing rolls the engine back.
    if (!txnId || !payload.trx) {
      throw recurringError(RecurringError.RUN_NOT_RECORDED, { type });
    }
    await this.insertRun(pending, txnId, payload.trx);
  }

  /**
   * Fallback for a create whose created event never reached `record` (an engine change): the transaction
   * is already committed, so record its run now, outside it, before anything can generate it again.
   */
  async recordCommitted(pending: PendingRun, txnId: number): Promise<void> {
    await this.insertRun(pending, txnId);
  }

  private async insertRun(
    pending: PendingRun,
    txnId: number,
    trx?: Knex.Transaction,
  ): Promise<void> {
    await this.runModel().query(trx).insert({
      templateId: pending.templateId,
      occurrenceKey: pending.occurrenceKey,
      occurrenceDate: pending.occurrenceDate,
      kind: pending.kind,
      txnType: pending.txnType,
      txnId,
      createdAt: new Date(),
    });
    pending.txnId = txnId;
  }

  @OnEvent(events.saleInvoice.onCreated, { suppressErrors: false })
  onInvoice(p: CreatedPayload) {
    return this.record('invoice', p);
  }

  @OnEvent(events.saleReceipt.onCreated, { suppressErrors: false })
  onReceipt(p: CreatedPayload) {
    return this.record('sales_receipt', p);
  }

  @OnEvent(events.saleEstimate.onCreated, { suppressErrors: false })
  onEstimate(p: CreatedPayload) {
    return this.record('estimate', p);
  }

  @OnEvent(events.creditNote.onCreated, { suppressErrors: false })
  onCreditNote(p: CreatedPayload) {
    return this.record('credit_memo', p);
  }

  @OnEvent(events.bill.onCreated, { suppressErrors: false })
  onBill(p: CreatedPayload) {
    return this.record('bill', p);
  }

  @OnEvent(events.expenses.onCreated, { suppressErrors: false })
  onExpense(p: CreatedPayload) {
    return this.record('expense', p);
  }

  @OnEvent(events.vendorCredit.onCreated, { suppressErrors: false })
  onVendorCredit(p: CreatedPayload) {
    return this.record('vendor_credit', p);
  }

  @OnEvent(events.manualJournals.onCreated, { suppressErrors: false })
  onJournal(p: CreatedPayload) {
    return this.record('journal_entry', p);
  }

  @OnEvent(events.cashflow.onTransactionCreated, { suppressErrors: false })
  onTransfer(p: CreatedPayload) {
    return this.record('transfer', p);
  }
}
