import { GetMatchedTransactionsByType } from './GetMatchedTransactionsByType';
import { GetMatchedTransactionCashflowTransformer } from './GetMatchedTransactionCashflowTransformer';
import { GetMatchedTransactionsFilter } from '../types';
import { BankTransaction } from '@/modules/BankingTransactions/models/BankTransaction';
import { TransformerInjectable } from '@/modules/Transformer/TransformerInjectable.service';
import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { cashflowNormalOn } from '@/modules/ob/BankFeed/cashflowSides';

@Injectable()
export class GetMatchedTransactionsByCashflow extends GetMatchedTransactionsByType {
  constructor(
    protected readonly transformer: TransformerInjectable,

    @Inject(BankTransaction.name)
    protected readonly bankTransactionModel: TenantModelProxy<
      typeof BankTransaction
    >,

    @Inject(UncategorizedBankTransaction.name)
    protected readonly uncategorizedModel: TenantModelProxy<
      typeof UncategorizedBankTransaction
    >,
  ) {
    super();
  }

  /**
   * Retrieve the transactions that can match lines of the given bank account. A transfer
   * is offered on both of its accounts, on each until it is matched there.
   * @param {number} tenantId
   * @param {GetMatchedTransactionsFilter} filter
   * @returns
   */
  async getMatchedTransactions(
    filter: Omit<GetMatchedTransactionsFilter, 'transactionType'>,
  ): Promise<any> {
    // Lines of several accounts together never match one transaction.
    if (filter.accountIds?.length !== 1) return [];
    const [accountId] = filter.accountIds;

    const transactions = await this.bankTransactionModel()
      .query()
      .withGraphFetched('creditAccount')
      .onBuild((q) => {
        q.where((account) =>
          account
            .where('cashflowAccountId', accountId)
            .orWhere('creditAccountId', accountId),
        );
        // Not matched to a bank transaction of this account.
        q.whereNotExists(
          this.bankTransactionModel()
            .relatedQuery('matchedBankTransaction')
            .whereIn(
              'uncategorizedTransactionId',
              this.uncategorizedModel()
                .query()
                .where('accountId', accountId)
                .select('id'),
            ),
        );
        // Not voided.
        q.whereNot('amount', 0);

        // Not categorized.
        q.modify('notCategorized');

        // Published.
        q.modify('published');

        if (filter.fromDate) {
          q.where('date', '>=', filter.fromDate);
        }
        if (filter.toDate) {
          q.where('date', '<=', filter.toDate);
        }
        q.orderBy('date', 'DESC');
      });

    const candidates = [];
    for (const transaction of transactions) {
      const transactionNormal = cashflowNormalOn(transaction, accountId);
      if (!transactionNormal) continue;
      const pojo = await this.toPojo(transaction);
      candidates.push({ ...pojo, transactionNormal });
    }
    return candidates;
  }

  protected toPojo(transaction: BankTransaction) {
    return this.transformer.transform(
      transaction,
      new GetMatchedTransactionCashflowTransformer(),
    );
  }
}
