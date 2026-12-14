import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { GetMatchedTransactionsByType } from '@/modules/BankingMatching/queries/GetMatchedTransactionsByType';
import { MatchTransactionsTypesRegistry } from '@/modules/BankingMatching/commands/MatchTransactionsTypesRegistry';
import { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import { ObBankDeposit } from '@/modules/ob/BankDeposits/models/ObBankDeposit.model';
import type {
  GetMatchedTransactionsFilter,
  IMatchTransactionDTO,
  MatchedTransactionPOJO,
} from '@/modules/BankingMatching/types';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { toMilli } from './money';

export const BANK_DEPOSIT_MATCH_TYPE = 'BankDeposit';

const toPojo = (d: ObBankDeposit) => {
  const date = moment(d.depositDate).format('YYYY-MM-DD');
  const amount = Number(d.total);
  return {
    amount,
    amountFormatted: amount.toFixed(2),
    date,
    dateFormatted: date,
    referenceNo: d.referenceNo ?? '',
    transactionNo: d.referenceNo ?? `Deposit ${d.id}`,
    transactionId: d.id,
    transactionType: BANK_DEPOSIT_MATCH_TYPE,
    transactionNormal: 'debit',
    depositAccountId: d.depositAccountId,
  };
};

/**
 * Why a deposit cannot match the given feed lines, or null when it can: it must not be matched already,
 * and every line must be money in on the deposit's bank account.
 */
export function depositMatchError(
  deposit: { depositAccountId: number },
  alreadyMatched: boolean,
  lines: { accountId: number; amount: number | string }[],
): BankFeedError | null {
  if (alreadyMatched) return BankFeedError.BANK_FEED_MATCH_ALREADY_MATCHED;
  const wrong = lines.some(
    (l) =>
      Number(l.accountId) !== Number(deposit.depositAccountId) ||
      toMilli(l.amount) <= 0,
  );
  return wrong ? BankFeedError.BANK_FEED_MATCH_ACCOUNT_MISMATCH : null;
}

/**
 * Evenbooks C1: A5 bank deposits as a match target for a money-in feed line. Registered in the
 * engine's match-type registry, so the engine's MatchBankTransactions validates the total and links it.
 */
@Injectable()
export class BankDepositMatchType
  extends GetMatchedTransactionsByType
  implements OnModuleInit
{
  constructor(
    @Inject(ObBankDeposit.name)
    private readonly depositModel: TenantModelProxy<typeof ObBankDeposit>,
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
      BANK_DEPOSIT_MATCH_TYPE,
      this,
    );
  }

  /** Live deposits not matched yet, optionally for one bank account. */
  public async getMatchedTransactions(
    filter: Partial<GetMatchedTransactionsFilter> & { accountId?: number },
  ): Promise<any> {
    const matched = await this.matchedModel()
      .query()
      .where('referenceType', BANK_DEPOSIT_MATCH_TYPE)
      .select('referenceId');
    const taken = matched.map((m) => m.referenceId);
    const deposits = await this.depositModel()
      .query()
      .whereNull('voided_at')
      .whereNull('deleted_at')
      .onBuild((q) => {
        if (taken.length) q.whereNotIn('id', taken);
        if (filter.accountId) q.where('deposit_account_id', filter.accountId);
        if (filter.fromDate) q.where('deposit_date', '>=', filter.fromDate);
        if (filter.toDate) q.where('deposit_date', '<=', filter.toDate);
      })
      .orderBy('deposit_date', 'desc')
      .limit(200);
    return deposits.map(toPojo);
  }

  /** Validation lookup: a live deposit that is not matched yet (null otherwise, which the engine refuses). */
  public async getMatchedTransaction(
    transactionId: number,
  ): Promise<MatchedTransactionPOJO> {
    const deposit = await this.depositModel()
      .query()
      .findById(transactionId)
      .whereNull('voided_at')
      .whereNull('deleted_at');
    if (!deposit) return null as any;
    if (await this.isMatched(transactionId)) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ALREADY_MATCHED);
    }
    return toPojo(deposit) as any;
  }

  /**
   * Links the deposit inside the engine's match transaction. Re-checks under row locks, so two concurrent
   * matches of the same deposit cannot both pass: the deposit row is locked, then the existing links and
   * the feed lines' account and direction are checked.
   */
  public async createMatchedTransaction(
    uncategorizedTransactionIds: Array<number>,
    dto: IMatchTransactionDTO,
    trx?: Knex.Transaction,
  ) {
    const query = this.depositModel()
      .query(trx)
      .findById(dto.referenceId)
      .whereNull('voided_at')
      .whereNull('deleted_at');
    if (trx) query.forUpdate();
    const deposit = await query;
    if (!deposit) {
      throw bankFeedError(BankFeedError.BANK_FEED_MATCH_ACCOUNT_MISMATCH);
    }
    const lines = await this.uncategorizedModel()
      .query(trx)
      .whereIn('id', uncategorizedTransactionIds);
    const code = depositMatchError(
      deposit,
      await this.isMatched(dto.referenceId, trx),
      lines.length === uncategorizedTransactionIds.length
        ? lines
        : [{ accountId: -1, amount: 0 }],
    );
    if (code) throw bankFeedError(code);
    await super.createMatchedTransaction(uncategorizedTransactionIds, dto, trx);
  }

  private async isMatched(depositId: number, trx?: Knex.Transaction) {
    const row = await this.matchedModel()
      .query(trx)
      .where('referenceType', BANK_DEPOSIT_MATCH_TYPE)
      .where('referenceId', depositId)
      .first();
    return !!row;
  }
}
