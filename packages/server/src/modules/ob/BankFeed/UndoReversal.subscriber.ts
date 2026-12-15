import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { ICashflowTransactionUncategorizingPayload } from '@/modules/BankingCategorize/types/BankingCategorize.types';
import { IBankTransactionUnmatchingEventPayload } from '@/modules/BankingMatching/types';
import { UnmatchMatchedBankTransaction } from '@/modules/BankingMatching/commands/UnmatchMatchedTransaction.service';
import { VoidDocumentService, VOIDS_TABLE } from '../Void/VoidDocument.service';
import { VOID_DOCUMENTS_BY_TYPE } from '../Void/VoidDocuments.registry';
import {
  CASHFLOW_REFERENCE,
  cashflowTransactionsToVoid,
  MATCH_CREATED_PAYMENTS,
  matchCreatedPayments,
  PaymentApplication,
} from './undoReversal.utils';

/**
 * Evenbooks C1u: undoing a bank line never deletes posted ledger rows.
 *
 * - Uncategorize (engine `DELETE /banking/categorize/:id`, bulk, and the bank-feed Undo): the cashflow
 *   transaction the line created is voided through A1 (zeroed, ledger reversed on its date) instead of
 *   deleted. Its link to the line is cleared so the line can be categorized again into a new document.
 * - Unmatch: a payment the match itself created for an invoice or bill is voided, so the invoice or
 *   bill is open again. A document the user matched directly is left as it is. When several lines
 *   were matched together, the created payment is linked to all of them: unmatching one line
 *   unmatches the whole group (every line back to For review) and voids the payment once.
 *
 * Both run inside the engine's transaction. See docs/evenbooks/design/c1-undo-as-reversal.md.
 */
@Injectable()
export class UndoReversalSubscriber {
  constructor(
    private readonly voids: VoidDocumentService,
    private readonly unmatch: UnmatchMatchedBankTransaction,
  ) {}

  @OnEvent(events.cashflow.onTransactionUncategorizing, {
    suppressErrors: false,
  })
  async voidCashflowTransactionOnUncategorize({
    oldUncategorizedTransactions,
    trx,
  }: ICashflowTransactionUncategorizingPayload) {
    const descriptor = VOID_DOCUMENTS_BY_TYPE.get(CASHFLOW_REFERENCE);
    for (const id of cashflowTransactionsToVoid(oldUncategorizedTransactions)) {
      await this.voids.voidDocument(descriptor, id, 'Undo', trx, {
        fromBankFeedUndo: true,
      });
      // The void snapshot keeps the original link; the live row no longer counts as categorized.
      await trx('cashflowTransactions')
        .where('id', id)
        .update({ uncategorizedTransactionId: null });
    }
  }

  @OnEvent(events.bankMatch.onUnmatching, { suppressErrors: false })
  async voidCreatedPaymentOnUnmatch({
    uncategorizedTransactionId,
    trx,
  }: IBankTransactionUnmatchingEventPayload) {
    const lineId = Number(uncategorizedTransactionId);
    const rows = await trx('matchedBankTransactions')
      .where('uncategorizedTransactionId', lineId)
      .select('referenceType', 'referenceId');
    const applications = await this.paymentApplications(rows, trx);
    const created = matchCreatedPayments(rows, applications);
    if (!created.length) return;

    // The engine deletes these link rows right after this event; removing them first (and the
    // group's below) lets the A1 matched-to-bank check refuse a payment still matched elsewhere.
    await trx('matchedBankTransactions')
      .where('uncategorizedTransactionId', lineId)
      .delete();

    for (const payment of created) {
      // A multi-line match links one created payment to every line of the group. Unmatch the other
      // lines too (engine command, same transaction), or a line back in For review would count the
      // money twice when categorized again. Each nested unmatch removes its own link rows first, so
      // a line already handled further down is skipped here.
      const groupLines = await trx('matchedBankTransactions')
        .where({
          referenceType: payment.referenceType,
          referenceId: payment.referenceId,
        })
        .select('uncategorizedTransactionId');
      const otherLines = [
        ...new Set(groupLines.map((r) => Number(r.uncategorizedTransactionId))),
      ];
      for (const otherLineId of otherLines) {
        const stillLinked = await trx('matchedBankTransactions')
          .where({
            uncategorizedTransactionId: otherLineId,
            referenceType: payment.referenceType,
            referenceId: payment.referenceId,
          })
          .first('id');
        if (!stillLinked) continue;
        await this.unmatch.unmatchMatchedTransaction(otherLineId, trx);
      }
      const voided = await trx(VOIDS_TABLE)
        .where({
          documentType: payment.referenceType,
          documentId: payment.referenceId,
        })
        .first('id');
      if (voided) continue;
      await this.voids.voidDocument(
        VOID_DOCUMENTS_BY_TYPE.get(payment.referenceType),
        payment.referenceId,
        'Unmatch',
        trx,
      );
    }
  }

  private async paymentApplications(
    rows: Array<{ referenceType: string; referenceId: number }>,
    trx: Knex.Transaction,
  ): Promise<PaymentApplication[]> {
    const result: PaymentApplication[] = [];
    for (const pair of MATCH_CREATED_PAYMENTS) {
      const ids = rows
        .filter((r) => r.referenceType === pair.paymentType)
        .map((r) => Number(r.referenceId));
      if (!ids.length) continue;
      const entries = await trx(pair.entriesTable)
        .whereIn(pair.paymentKey, ids)
        .select(pair.paymentKey, pair.documentKey);
      for (const e of entries) {
        result.push({
          paymentType: pair.paymentType,
          paymentId: Number(e[pair.paymentKey]),
          documentId: Number(e[pair.documentKey]),
        });
      }
    }
    return result;
  }
}
