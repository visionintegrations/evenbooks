import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Knex } from 'knex';
import { GetMatchedTransactionsByExpenses } from '@/modules/BankingMatching/queries/GetMatchedTransactionsByExpenses';
import { MatchTransactionsTypesRegistry } from '@/modules/BankingMatching/commands/MatchTransactionsTypesRegistry';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import type {
  IMatchTransactionDTO,
  MatchedTransactionPOJO,
} from '@/modules/BankingMatching/types';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { isRecordMatched } from './matchedRecord';

export const EXPENSE_MATCH_TYPE = 'Expense';

/**
 * Evenbooks C1: the engine's expense match type, matched at most once and only with lines of the account
 * the expense was paid from. It replaces the engine's entry in
 * the match-type registry. As for recorded payments, the expense row is locked inside the match
 * transaction before its links are read, so of two matches arriving together the second one waits and
 * is refused.
 */
@Injectable()
export class ExpenseMatchType
  extends GetMatchedTransactionsByExpenses
  implements OnModuleInit
{
  @Inject(UncategorizedBankTransaction.name)
  private readonly uncategorizedModel: TenantModelProxy<
    typeof UncategorizedBankTransaction
  >;

  onModuleInit() {
    MatchTransactionsTypesRegistry.getInstance().register(
      EXPENSE_MATCH_TYPE,
      this,
    );
  }

  /** Validation lookup: refuses an expense that is matched already. */
  public async getMatchedTransaction(
    transactionId: number,
    trx?: Knex.Transaction,
  ): Promise<MatchedTransactionPOJO> {
    if (trx) {
      await this.expenseModel().query(trx).findById(transactionId).forUpdate();
    }
    if (
      await isRecordMatched(
        this.matchedBankTransactionModel,
        EXPENSE_MATCH_TYPE,
        transactionId,
        trx,
      )
    ) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ALREADY_MATCHED);
    }
    return super.getMatchedTransaction(transactionId);
  }

  /** Number shown for an expense that is matched already. */
  public async matchedNumber(transactionId: number): Promise<string | null> {
    const expense = await this.expenseModel().query().findById(transactionId);
    return expense?.referenceNo || null;
  }

  /**
   * Links the expense under the canonical type, which the guards look up, however the request spelled it.
   * Every line has to be on the account the expense was paid from; the expense is locked by now.
   */
  public async createMatchedTransaction(
    uncategorizedTransactionIds: Array<number>,
    dto: IMatchTransactionDTO,
    trx?: Knex.Transaction,
  ) {
    const expense = await this.expenseModel()
      .query(trx)
      .findById(dto.referenceId);
    const lines = await this.uncategorizedModel()
      .query(trx)
      .whereIn('id', uncategorizedTransactionIds);
    const accountId = Number(expense?.paymentAccountId);
    if (
      lines.length !== uncategorizedTransactionIds.length ||
      lines.some((line) => Number(line.accountId) !== accountId)
    ) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ACCOUNT_MISMATCH);
    }
    await super.createMatchedTransaction(
      uncategorizedTransactionIds,
      { ...dto, referenceType: EXPENSE_MATCH_TYPE },
      trx,
    );
  }
}
