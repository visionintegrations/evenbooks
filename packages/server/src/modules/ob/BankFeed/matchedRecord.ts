import type { Knex } from 'knex';
import type { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import type { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';

/**
 * Whether a record is matched to a bank line. Inside a match transaction, lock the record's own row
 * first: a concurrent match of it has then either committed its links or not read them yet.
 * With `accountId`, only lines of that bank account count.
 */
export async function isRecordMatched(
  matchedModel: TenantModelProxy<typeof MatchedBankTransaction>,
  referenceType: string,
  referenceId: number,
  trx?: Knex.Transaction,
  accountId?: number,
): Promise<boolean> {
  const row = await matchedModel()
    .query(trx)
    .where('referenceType', referenceType)
    .where('referenceId', referenceId)
    .onBuild((q) => {
      if (accountId === undefined) return;
      q.whereIn('uncategorizedTransactionId', (lines) =>
        lines
          .from('uncategorized_cashflow_transactions')
          .where('account_id', accountId)
          .select('id'),
      );
    })
    .first();
  return !!row;
}
