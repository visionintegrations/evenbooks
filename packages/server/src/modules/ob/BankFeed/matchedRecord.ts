import type { Knex } from 'knex';
import type { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import type { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';

/**
 * Whether a record is matched to a bank line. Inside a match transaction, lock the record's own row
 * first: a concurrent match of it has then either committed its links or not read them yet.
 */
export async function isRecordMatched(
  matchedModel: TenantModelProxy<typeof MatchedBankTransaction>,
  referenceType: string,
  referenceId: number,
  trx?: Knex.Transaction,
): Promise<boolean> {
  const row = await matchedModel()
    .query(trx)
    .where('referenceType', referenceType)
    .where('referenceId', referenceId)
    .first();
  return !!row;
}
