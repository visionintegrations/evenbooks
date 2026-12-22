import { Knex } from 'knex';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { BankReconciliation } from '@/modules/BankingReconciliation/models/BankReconciliation';
import { BankReconciliationStatus } from '@/modules/BankingReconciliation/types/BankingReconciliation.types';
import { tickedRowIds } from '@/modules/BankingReconciliation/reconciliationTicks';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import {
  draftTotalsAfter,
  movementMilli,
  untickReference,
} from './reconcile.utils';

/**
 * Removes a document's ticks from the in-progress reconcile drafts of the given accounts. The
 * stored cleared balance and difference follow. Call it before the reversal is posted.
 */
export async function untickDocumentFromDrafts(
  models: {
    reconciliationModel: TenantModelProxy<typeof BankReconciliation>;
    ledgerModel: TenantModelProxy<typeof AccountTransaction>;
  },
  document: {
    accountIds: number[];
    referenceType: string;
    referenceId: number;
  },
  trx: Knex.Transaction,
): Promise<void> {
  const { accountIds, referenceType, referenceId } = document;
  const drafts = await models
    .reconciliationModel()
    .query(trx)
    .whereIn('accountId', accountIds)
    .where('status', BankReconciliationStatus.InProgress)
    .orderBy('id')
    .forUpdate()
    .withGraphFetched('account');
  for (const rec of drafts) {
    const { kept, removed } = untickReference(
      rec.draftTransactions,
      referenceType,
      referenceId,
    );
    if (!removed.length) continue;
    const ledgerRows = await models
      .ledgerModel()
      .query(trx)
      .where('accountId', rec.accountId)
      .where('referenceType', referenceType)
      .where('referenceId', referenceId);
    const rows = ledgerRows
      .filter((r) => Number(r.accountId) === Number(rec.accountId))
      .filter((r: any) => r.basis !== 'cash');
    const removedIds = tickedRowIds(rows, removed);
    const delta = rows
      .filter((r) => removedIds.has(Number(r.id)))
      .reduce((a, r) => a + movementMilli(rec.account.accountType, r), 0);
    await models
      .reconciliationModel()
      .query(trx)
      .findById(rec.id)
      .patch({
        draftTransactions: kept,
        ...draftTotalsAfter(rec, -delta),
      } as any);
  }
}
