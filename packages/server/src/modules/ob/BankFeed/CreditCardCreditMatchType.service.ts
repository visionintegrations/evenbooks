import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { GetMatchedTransactionsByType } from '@/modules/BankingMatching/queries/GetMatchedTransactionsByType';
import { MatchTransactionsTypesRegistry } from '@/modules/BankingMatching/commands/MatchTransactionsTypesRegistry';
import { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import { ObCreditCardCredit } from '@/modules/ob/CreditCardCredits/models/ObCreditCardCredit.model';
import { CREDIT_CARD_CREDIT_REFERENCE } from '@/modules/ob/CreditCardCredits/CreditCardCredits.utils';
import type {
  GetMatchedTransactionsFilter,
  IMatchTransactionDTO,
  MatchedTransactionPOJO,
} from '@/modules/BankingMatching/types';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { depositMatchError } from './BankDepositMatchType.service';

export const CREDIT_CARD_CREDIT_MATCH_TYPE = CREDIT_CARD_CREDIT_REFERENCE;

const toPojo = (c: ObCreditCardCredit) => {
  const date = moment(c.creditDate).format('YYYY-MM-DD');
  const amount = Number(c.total);
  return {
    amount,
    amountFormatted: amount.toFixed(2),
    date,
    dateFormatted: date,
    referenceNo: c.referenceNo ?? '',
    transactionNo: c.referenceNo ?? `Card credit ${c.id}`,
    transactionId: c.id,
    transactionType: CREDIT_CARD_CREDIT_MATCH_TYPE,
    transactionNormal: 'debit',
    cardAccountId: c.cardAccountId,
  };
};

/**
 * Evenbooks M8 P2: credit card credits as a match target for a money-in feed line on the card
 * account (the card balance owed falls). Same contract as BankDepositMatchType.
 */
@Injectable()
export class CreditCardCreditMatchType
  extends GetMatchedTransactionsByType
  implements OnModuleInit
{
  constructor(
    @Inject(ObCreditCardCredit.name)
    private readonly creditModel: TenantModelProxy<typeof ObCreditCardCredit>,
    @Inject(MatchedBankTransaction.name)
    private readonly matchedModel: TenantModelProxy<
      typeof MatchedBankTransaction
    >,
    @Inject(UncategorizedBankTransaction.name)
    private readonly uncategorizedModel: TenantModelProxy<
      typeof UncategorizedBankTransaction
    >,
  ) {
    super();
    this.matchedBankTransactionModel = matchedModel;
  }

  onModuleInit() {
    MatchTransactionsTypesRegistry.getInstance().register(
      CREDIT_CARD_CREDIT_MATCH_TYPE,
      this,
    );
  }

  /** Live card credits not matched yet, optionally for one card account. */
  public async getMatchedTransactions(
    filter: Partial<GetMatchedTransactionsFilter> & { accountId?: number },
  ): Promise<any> {
    const matched = await this.matchedModel()
      .query()
      .where('referenceType', CREDIT_CARD_CREDIT_MATCH_TYPE)
      .select('referenceId');
    const taken = matched.map((m) => m.referenceId);
    const credits = await this.creditModel()
      .query()
      .whereNull('voided_at')
      .whereNull('deleted_at')
      .onBuild((q) => {
        if (taken.length) q.whereNotIn('id', taken);
        if (filter.accountId) q.where('card_account_id', filter.accountId);
        if (filter.fromDate) q.where('credit_date', '>=', filter.fromDate);
        if (filter.toDate) q.where('credit_date', '<=', filter.toDate);
      })
      .orderBy('credit_date', 'desc')
      .limit(200);
    return credits.map(toPojo);
  }

  public async getMatchedTransaction(
    transactionId: number,
  ): Promise<MatchedTransactionPOJO> {
    const credit = await this.creditModel()
      .query()
      .findById(transactionId)
      .whereNull('voided_at')
      .whereNull('deleted_at');
    if (!credit) return null as any;
    if (await this.isMatched(transactionId)) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ALREADY_MATCHED);
    }
    return toPojo(credit) as any;
  }

  /** Links the credit inside the engine's match transaction, re-checking under a row lock. */
  public async createMatchedTransaction(
    uncategorizedTransactionIds: Array<number>,
    dto: IMatchTransactionDTO,
    trx?: Knex.Transaction,
  ) {
    const query = this.creditModel()
      .query(trx)
      .findById(dto.referenceId)
      .whereNull('voided_at')
      .whereNull('deleted_at');
    if (trx) query.forUpdate();
    const credit = await query;
    if (!credit) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ACCOUNT_MISMATCH);
    }
    const lines = await this.uncategorizedModel()
      .query(trx)
      .whereIn('id', uncategorizedTransactionIds);
    const code = depositMatchError(
      { depositAccountId: credit.cardAccountId },
      await this.isMatched(dto.referenceId, trx),
      lines.length === uncategorizedTransactionIds.length
        ? lines
        : [{ accountId: -1, amount: 0 }],
    );
    if (code) throw bankFeedError(code);
    await super.createMatchedTransaction(uncategorizedTransactionIds, dto, trx);
  }

  private async isMatched(creditId: number, trx?: Knex.Transaction) {
    const row = await this.matchedModel()
      .query(trx)
      .where('referenceType', CREDIT_CARD_CREDIT_MATCH_TYPE)
      .where('referenceId', creditId)
      .first();
    return !!row;
  }
}
