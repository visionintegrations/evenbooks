import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import * as moment from 'moment';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { GetMatchedTransactionsByType } from '@/modules/BankingMatching/queries/GetMatchedTransactionsByType';
import { MatchTransactionsTypesRegistry } from '@/modules/BankingMatching/commands/MatchTransactionsTypesRegistry';
import { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import { ObBankDeposit } from '@/modules/ob/BankDeposits/models/ObBankDeposit.model';
import type {
  GetMatchedTransactionsFilter,
  MatchedTransactionPOJO,
} from '@/modules/BankingMatching/types';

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

  public async getMatchedTransaction(
    transactionId: number,
  ): Promise<MatchedTransactionPOJO> {
    const deposit = await this.depositModel()
      .query()
      .findById(transactionId)
      .whereNull('voided_at')
      .whereNull('deleted_at');
    return deposit ? (toPojo(deposit) as any) : (null as any);
  }
}
