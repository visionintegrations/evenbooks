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
  isGroupReference,
  matchCreatedPayments,
  MatchRow,
  paymentApplications,
} from './undoReversal.utils';

/**
 * Evenbooks C1u: undoing a bank line never deletes posted ledger rows.
 *
 * - Uncategorize (engine `DELETE /banking/categorize/:id`, bulk, and the bank-feed Undo): the cashflow
 *   transaction the line created is voided through A1 (zeroed, ledger reversed on its date) instead of
 *   deleted. Its link to the line is cleared so the line can be categorized again into a new document.
 * - Unmatch: a payment the match itself created for an invoice or bill is voided, so the invoice or
 *   bill is open again. A document the user matched directly is left as it is.
 * - Several lines matched together are all linked to the same records, so unmatching one line
 *   unmatches the whole group: every line is back in For review and a created payment is voided once.
 *   The two sides of a transfer are separate matches: undoing one leaves the other account's alone.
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
    const applications = await paymentApplications(rows, trx);
    const created = matchCreatedPayments(rows, applications);
    const groupLines = await this.otherLinesOfGroup(lineId, rows, trx);
    if (!created.length && !groupLines.length) return;

    // The engine deletes these link rows right after this event; removing them first (and the
    // group's below) lets the A1 matched-to-bank check refuse a payment still matched elsewhere.
    await trx('matchedBankTransactions')
      .where('uncategorizedTransactionId', lineId)
      .delete();

    // Unmatch the other lines too (engine command, same transaction), or a line back in For review
    // would count the money twice when categorized again. Each nested unmatch removes its own link
    // rows first, so a line already handled further down is skipped here.
    for (const otherLineId of groupLines) {
      const stillLinked = await trx('matchedBankTransactions')
        .where('uncategorizedTransactionId', otherLineId)
        .first('id');
      if (!stillLinked) continue;
      await this.unmatch.unmatchMatchedTransaction(otherLineId, trx);
    }

    for (const payment of created) {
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

  /** The other lines matched to the same records as this line, each once. */
  private async otherLinesOfGroup(
    lineId: number,
    rows: MatchRow[],
    trx: Knex.Transaction,
  ): Promise<number[]> {
    const lines = new Set<number>();
    for (const row of rows.filter(isGroupReference)) {
      const linked = await trx('matchedBankTransactions')
        .where({
          referenceType: row.referenceType,
          referenceId: row.referenceId,
        })
        .select('uncategorizedTransactionId');
      let ids = linked.map((r) => Number(r.uncategorizedTransactionId));
      if (row.referenceType === CASHFLOW_REFERENCE) {
        ids = await this.linesOnAccountOf(lineId, ids, trx);
      }
      ids.forEach((id) => lines.add(id));
    }
    lines.delete(lineId);
    return [...lines];
  }

  /** Of the given lines, those on the same bank account as a line. */
  private async linesOnAccountOf(
    lineId: number,
    ids: number[],
    trx: Knex.Transaction,
  ): Promise<number[]> {
    const lines = await trx('uncategorizedCashflowTransactions')
      .whereIn('id', [lineId, ...ids])
      .select('id', 'accountId');
    const accountId = lines.find((l) => Number(l.id) === lineId)?.accountId;
    return lines
      .filter((l) => l.accountId === accountId)
      .map((l) => Number(l.id));
  }
}
