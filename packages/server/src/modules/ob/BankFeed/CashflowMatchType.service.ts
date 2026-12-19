import { Injectable, OnModuleInit } from '@nestjs/common';
import { uniq } from 'lodash';
import { Knex } from 'knex';
import { GetMatchedTransactionsByCashflow } from '@/modules/BankingMatching/queries/GetMatchedTransactionsByCashflow';
import { MatchTransactionsTypesRegistry } from '@/modules/BankingMatching/commands/MatchTransactionsTypesRegistry';
import type { IMatchTransactionDTO } from '@/modules/BankingMatching/types';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { cashflowNormalOn } from './cashflowSides';
import { isRecordMatched } from './matchedRecord';
import { CASHFLOW_REFERENCE } from './undoReversal.utils';

/**
 * Evenbooks C1: the engine's cashflow match type, matched at most once per bank account and only with
 * lines of an account it moved money on. It replaces the engine's entry in the match-type registry. As
 * for expenses, the row is locked inside the match transaction before its links are read, so of two
 * matches arriving together the second one waits and is refused. A transfer is matched once on each of
 * its two accounts, with the direction it has there (see `cashflowSides`).
 */
@Injectable()
export class CashflowMatchType
  extends GetMatchedTransactionsByCashflow
  implements OnModuleInit
{
  onModuleInit() {
    MatchTransactionsTypesRegistry.getInstance().register(
      CASHFLOW_REFERENCE,
      this,
    );
  }

  /**
   * Validation lookup: refuses a transaction that does not belong to the account of the lines, or is
   * matched there already.
   */
  public async getMatchedTransaction(
    transactionId: number,
    trx?: Knex.Transaction,
    lineAccountIds: number[] = [],
  ) {
    const query = this.bankTransactionModel()
      .query(trx)
      .findById(transactionId);
    if (trx) query.forUpdate();
    await query;

    const transaction = await this.bankTransactionModel()
      .query(trx)
      .findById(transactionId)
      .whereNot('amount', 0)
      .modify('notCategorized')
      .modify('published')
      .withGraphFetched('creditAccount');
    // Missing, voided, or created from a bank line: the engine refuses null.
    if (!transaction) return null;

    const accounts = uniq(lineAccountIds.map(Number));
    const normal =
      accounts.length === 1 ? cashflowNormalOn(transaction, accounts[0]) : null;
    if (!normal) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ACCOUNT_MISMATCH);
    }
    if (
      await isRecordMatched(
        this.matchedBankTransactionModel,
        CASHFLOW_REFERENCE,
        transactionId,
        trx,
        accounts[0],
      )
    ) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ALREADY_MATCHED);
    }
    const pojo = await this.toPojo(transaction);
    return { ...pojo, transactionNormal: normal };
  }

  /** Number shown for a transaction that is matched already. */
  public async matchedNumber(transactionId: number): Promise<string | null> {
    const transaction = await this.bankTransactionModel()
      .query()
      .findById(transactionId);
    return transaction?.transactionNumber || transaction?.referenceNo || null;
  }

  /** Links the transaction under the canonical type, which the guards look up. */
  public async createMatchedTransaction(
    uncategorizedTransactionIds: Array<number>,
    dto: IMatchTransactionDTO,
    trx?: Knex.Transaction,
  ) {
    await super.createMatchedTransaction(
      uncategorizedTransactionIds,
      { ...dto, referenceType: CASHFLOW_REFERENCE },
      trx,
    );
  }
}
