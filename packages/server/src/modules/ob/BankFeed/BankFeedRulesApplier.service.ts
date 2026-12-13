import { Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { RecognizedBankTransaction } from '@/modules/BankingTranasctionsRegonize/models/RecognizedBankTransaction';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { BankFeedCommonService } from './BankFeedCommon.service';
import { BankFeedPostingService } from './BankFeedPosting.service';
import { ObBankRuleSettings } from './models/ObBankRuleSettings.model';
import { allocateRuleSplit } from './posting.utils';
import { fromMilli, toMilli } from './money';

export type RuleSuggestion =
  | { action: 'exclude'; ruleId: number }
  | {
      action: 'transfer';
      ruleId: number;
      accountId: number;
      memo?: string | null;
    }
  | {
      action: 'add';
      ruleId: number;
      payeeId?: number | null;
      memo?: string | null;
      accountId?: number;
      classId?: number | null;
      locationId?: number | null;
      lines?: Array<{
        accountId: number;
        amount: number;
        description?: string | null;
        classId?: number | null;
        locationId?: number | null;
      }>;
    };

/**
 * Evenbooks C1: turns an engine rule recognition (+ Evenbooks rule settings) into an action:
 * add (one category or a split by % / amount), transfer, or exclude. Used by "Accept" and by
 * auto-add after an import.
 */
@Injectable()
export class BankFeedRulesApplier {
  private readonly logger = new Logger(BankFeedRulesApplier.name);

  constructor(
    private readonly uow: UnitOfWork,
    private readonly common: BankFeedCommonService,
    private readonly postings: BankFeedPostingService,
    @Inject(UncategorizedBankTransaction.name)
    private readonly uncategorizedModel: TenantModelProxy<
      typeof UncategorizedBankTransaction
    >,
    @Inject(RecognizedBankTransaction.name)
    private readonly recognizedModel: TenantModelProxy<
      typeof RecognizedBankTransaction
    >,
    @Inject(ObBankRuleSettings.name)
    private readonly settingsModel: TenantModelProxy<typeof ObBankRuleSettings>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
  ) {}

  /** The suggestion for a recognized line, or null (no rule, or a split that cannot apply). */
  public async suggestionFor(
    line: UncategorizedBankTransaction,
    trx?: Knex.Transaction,
  ): Promise<RuleSuggestion | null> {
    if (!line.recognizedTransactionId) return null;
    const rec = await this.recognizedModel()
      .query(trx)
      .findById(line.recognizedTransactionId);
    if (!rec) return null;
    const settings = await this.settingsModel()
      .query(trx)
      .findOne({ bankRuleId: rec.bankRuleId });
    const ruleId = rec.bankRuleId;
    if (settings?.action === 'exclude') return { action: 'exclude', ruleId };

    const amountMilli = Math.abs(toMilli(line.amount));
    const memo = rec.assignedMemo || null;
    if (settings && settings.splitMode !== 'none') {
      const parts = allocateRuleSplit(
        settings.splitMode,
        settings.splits || [],
        amountMilli,
      );
      if (!parts) return null;
      return {
        action: 'add',
        ruleId,
        payeeId: settings.payeeId ?? null,
        memo,
        lines: parts.map((p) => ({
          accountId: p.accountId,
          amount: fromMilli(p.amountMilli),
          description: p.description ?? null,
          classId: p.classId ?? settings.classId ?? null,
          locationId: p.locationId ?? settings.locationId ?? null,
        })),
      };
    }
    if (!rec.assignedAccountId) return null;
    const account = await this.accountModel()
      .query(trx)
      .findById(rec.assignedAccountId);
    if (this.common.isTransferTarget(account)) {
      return { action: 'transfer', ruleId, accountId: account.id, memo };
    }
    return {
      action: 'add',
      ruleId,
      payeeId: settings?.payeeId ?? null,
      memo,
      accountId: rec.assignedAccountId,
      classId: settings?.classId ?? null,
      locationId: settings?.locationId ?? null,
    };
  }

  /** Applies the rule suggestion to a line already locked in For review. */
  public async applyInTransaction(
    line: UncategorizedBankTransaction,
    suggestion: RuleSuggestion,
    trx: Knex.Transaction,
  ) {
    if (suggestion.action === 'exclude') {
      await this.postings.excludeInTransaction(line, trx);
      return 'excluded' as const;
    }
    if (suggestion.action === 'transfer') {
      await this.postings.transferInTransaction(
        line,
        {
          accountId: suggestion.accountId,
          memo: suggestion.memo ?? undefined,
          ruleId: suggestion.ruleId,
        },
        trx,
      );
      return 'added' as const;
    }
    await this.postings.addInTransaction(
      line,
      {
        payeeId: suggestion.payeeId ?? undefined,
        memo: suggestion.memo ?? undefined,
        accountId: suggestion.accountId,
        classId: suggestion.classId ?? undefined,
        locationId: suggestion.locationId ?? undefined,
        lines: suggestion.lines as any,
        ruleId: suggestion.ruleId,
      },
      trx,
    );
    return 'added' as const;
  }

  /** Batch "Accept": applies each selected line's rule suggestion (each in its own transaction). */
  public async accept(ids: number[]) {
    const results: Array<{
      id: number;
      ok: boolean;
      result?: string;
      error?: string;
    }> = [];
    for (const id of ids) {
      try {
        const result = await this.uow.withTransaction(async (trx) => {
          const line = await this.postings.lockReviewLine(id, trx);
          const suggestion = await this.suggestionFor(line, trx);
          if (!suggestion)
            throw bankFeedError(BankFeedError.BANK_FEED_NO_SUGGESTION);
          return this.applyInTransaction(line, suggestion, trx);
        });
        results.push({ id, ok: true, result });
      } catch (e: any) {
        results.push({
          id,
          ok: false,
          error: e?.errorType ?? e?.message ?? 'ERROR',
        });
      }
    }
    return {
      accepted: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  /** After an import: lines recognized by a rule with "Automatically confirm" are posted / excluded. */
  public async applyAutoRules(lineIds: number[]) {
    let autoAdded = 0;
    let autoExcluded = 0;
    const lines = await this.uncategorizedModel()
      .query()
      .whereIn('id', lineIds)
      .whereNotNull('recognizedTransactionId');
    for (const candidate of lines) {
      const rec = await this.recognizedModel()
        .query()
        .findById(candidate.recognizedTransactionId);
      const settings = rec
        ? await this.settingsModel()
            .query()
            .findOne({ bankRuleId: rec.bankRuleId })
        : null;
      if (!settings?.autoAdd) continue;
      try {
        const result = await this.uow.withTransaction(async (trx) => {
          const line = await this.postings.lockReviewLine(candidate.id, trx);
          const suggestion = await this.suggestionFor(line, trx);
          if (!suggestion) return null;
          return this.applyInTransaction(line, suggestion, trx);
        });
        if (result === 'added') autoAdded += 1;
        if (result === 'excluded') autoExcluded += 1;
      } catch (e: any) {
        // The line stays in For review (e.g. a split that no longer fits, a locked period).
        this.logger.warn(
          `auto-add skipped line ${candidate.id}: ${e?.errorType ?? e?.message}`,
        );
      }
    }
    return { autoAdded, autoExcluded };
  }
}
