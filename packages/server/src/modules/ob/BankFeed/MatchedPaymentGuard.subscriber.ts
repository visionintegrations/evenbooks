import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { camelCase, upperFirst } from 'lodash';
import { events } from '@/common/events/events';
import { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import type { IBankTransactionMatchingEventPayload } from '@/modules/BankingMatching/types';
import type { IBillPaymentEventEditedPayload } from '@/modules/BillPayments/types/BillPayments.types';
import type { IExpenseEventEditPayload } from '@/modules/Expenses/Expenses.types';
import type { IPaymentReceivedEditedPayload } from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import {
  BILL_PAYMENT_MATCH_TYPE,
  PAYMENT_RECEIVED_MATCH_TYPE,
  PaymentBankFields,
  paymentBankFieldsUnchanged,
} from './PaymentMatchType.utils';
import {
  matchCreatedPayments,
  paymentApplications,
} from './undoReversal.utils';

/**
 * Evenbooks C1: keeps a bank match and its payment (or expense) consistent.
 *
 * - A matched payment or expense keeps its amount, currency, rate, account and date; other fields stay editable.
 *   Deleting is refused by the engine's matching guards and voiding by the A1 bank checks.
 * - One match cannot hold the same record twice, nor an invoice (bill) together with a payment already
 *   applied to it: undoing the match would take that payment for one the match created, and void it.
 */
@Injectable()
export class MatchedPaymentGuardSubscriber {
  constructor(
    @Inject(MatchedBankTransaction.name)
    private readonly matchedModel: TenantModelProxy<
      typeof MatchedBankTransaction
    >,
  ) {}

  @OnEvent(events.billPayment.onEdited, { suppressErrors: false })
  async guardBillPaymentEdited({
    oldBillPayment,
    billPayment,
    trx,
  }: IBillPaymentEventEditedPayload) {
    const read = (p: typeof billPayment): PaymentBankFields => ({
      amount: p.amount,
      currencyCode: p.currencyCode,
      exchangeRate: p.exchangeRate,
      accountId: p.paymentAccountId,
      date: p.paymentDate,
    });
    await this.assertUnchanged(
      BILL_PAYMENT_MATCH_TYPE,
      oldBillPayment.id,
      read(oldBillPayment),
      read(billPayment),
      trx,
    );
  }

  @OnEvent(events.paymentReceive.onEdited, { suppressErrors: false })
  async guardPaymentReceivedEdited({
    oldPaymentReceive,
    paymentReceive,
    trx,
  }: IPaymentReceivedEditedPayload) {
    const read = (p: typeof paymentReceive): PaymentBankFields => ({
      amount: p.amount,
      currencyCode: p.currencyCode,
      exchangeRate: p.exchangeRate,
      accountId: p.depositAccountId,
      date: p.paymentDate,
    });
    await this.assertUnchanged(
      PAYMENT_RECEIVED_MATCH_TYPE,
      oldPaymentReceive.id,
      read(oldPaymentReceive),
      read(paymentReceive),
      trx,
    );
  }

  @OnEvent(events.expenses.onEdited, { suppressErrors: false })
  async guardExpenseEdited({
    oldExpense,
    expense,
    trx,
  }: IExpenseEventEditPayload) {
    const read = (e: typeof expense): PaymentBankFields => ({
      amount: e.totalAmount,
      currencyCode: e.currencyCode,
      exchangeRate: e.exchangeRate,
      accountId: e.paymentAccountId,
      date: e.paymentDate,
    });
    await this.assertUnchanged(
      'Expense',
      oldExpense.id,
      read(oldExpense),
      read(expense),
      trx,
    );
  }

  @OnEvent(events.bankMatch.onMatching, { suppressErrors: false })
  async guardMatchSelection({
    matchedTransactions,
    trx,
  }: IBankTransactionMatchingEventPayload) {
    // The same spelling rule as the engine's match-type registry.
    const rows = matchedTransactions.map((m) => ({
      referenceType: upperFirst(camelCase(m.referenceType)),
      referenceId: Number(m.referenceId),
    }));
    const keys = rows.map((r) => `${r.referenceType}:${r.referenceId}`);
    if (new Set(keys).size !== keys.length) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_DUPLICATE);
    }
    const applications = await paymentApplications(rows, trx);
    if (matchCreatedPayments(rows, applications).length) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_PAYMENT_OF_DOCUMENT);
    }
  }

  private async assertUnchanged(
    referenceType: string,
    referenceId: number,
    before: PaymentBankFields,
    after: PaymentBankFields,
    trx?: Knex.Transaction,
  ) {
    if (paymentBankFieldsUnchanged(before, after)) return;
    const matched = await this.matchedModel()
      .query(trx)
      .findOne({ referenceType, referenceId });
    if (matched) {
      throw new ServiceError(
        'DOCUMENT_MATCHED_TO_BANK',
        'The transaction is matched to a bank transaction. Unmatch it before changing its amount, account or date.',
        { referenceType, referenceId },
        HttpStatus.BAD_REQUEST,
      );
    }
  }
}
