import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { ICashflowTransactionUncategorizingPayload } from '@/modules/BankingCategorize/types/BankingCategorize.types';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { BankFeedPostingService } from './BankFeedPosting.service';
import { BANK_FEED_POSTING_REFERENCE } from './posting.utils';

/**
 * Evenbooks C1: when a bank line categorized by a `BankFeedPosting` is uncategorized (our Undo or the
 * engine's DELETE /banking/categorize/:id), void the posting in the same DB transaction. The engine's
 * own subscriber only deletes `CashflowTransaction` references, so it leaves ours alone.
 */
@Injectable()
export class BankFeedUncategorizeSubscriber {
  constructor(
    private readonly postings: BankFeedPostingService,
    private readonly auditLog: AuditLogService,
  ) {}

  @OnEvent(events.cashflow.onTransactionUncategorizing, {
    suppressErrors: false,
  })
  async voidPostingOnUncategorize({
    oldUncategorizedTransactions,
    trx,
  }: ICashflowTransactionUncategorizingPayload) {
    const refs = new Set<number>();
    for (const line of oldUncategorizedTransactions || []) {
      if (line.categorizeRefType === BANK_FEED_POSTING_REFERENCE) {
        refs.add(line.categorizeRefId);
      }
    }
    for (const postingId of refs) {
      const posting = await this.postings.voidInTransaction(
        postingId,
        'Undo',
        trx,
      );
      await this.auditLog.record({
        trx,
        action: 'reverted',
        subject: AbilitySubject.Cashflow,
        subjectId: postingId,
        metadata: {
          type: BANK_FEED_POSTING_REFERENCE,
          kind: posting.kind,
          amount: posting.amount,
          reason: 'Undo',
        },
      });
    }
  }
}
