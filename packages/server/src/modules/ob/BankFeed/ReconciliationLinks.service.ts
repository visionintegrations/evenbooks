import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { BankReconciliation } from '@/modules/BankingReconciliation/models/BankReconciliation';
import { BankReconciliationTransaction } from '@/modules/BankingReconciliation/models/BankReconciliationTransaction';
import { BankReconciliationStatus } from '@/modules/BankingReconciliation/types/BankingReconciliation.types';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { untickDocumentFromDrafts } from './untickDrafts';

/**
 * What a void needs to know about reconciliations: a document in a finished one is refused, and
 * its ticks in one that is still in progress are removed.
 */
@Injectable()
export class ReconciliationLinksService {
  constructor(
    @Inject(BankReconciliationTransaction.name)
    private readonly reconciledModel: TenantModelProxy<
      typeof BankReconciliationTransaction
    >,

    @Inject(BankReconciliation.name)
    private readonly reconciliationModel: TenantModelProxy<
      typeof BankReconciliation
    >,

    @Inject(AccountTransaction.name)
    private readonly ledgerModel: TenantModelProxy<typeof AccountTransaction>,
  ) {}

  /**
   * The finished reconciliation that holds the document, or null. The reconciliations in progress
   * on its accounts are locked first, as finishing one does, so none can finish between this check
   * and the reversal. Call it before the ledger rows are locked.
   */
  public async findReconciliationId(
    referenceType: string,
    referenceId: number,
    trx: Knex.Transaction,
  ): Promise<number | null> {
    const rows = await this.ledgerModel()
      .query(trx)
      .select('accountId')
      .where('referenceType', referenceType)
      .where('referenceId', referenceId);
    const accountIds = [...new Set(rows.map((r) => Number(r.accountId)))];
    if (accountIds.length) {
      await this.reconciliationModel()
        .query(trx)
        .whereIn('accountId', accountIds)
        .where('status', BankReconciliationStatus.InProgress)
        .orderBy('id')
        .forUpdate();
    }
    const row = await this.reconciledModel()
      .query(trx)
      .where('referenceType', referenceType)
      .where('referenceId', referenceId)
      .forUpdate()
      .first();
    return row ? Number(row.reconciliationId) : null;
  }

  /** Call it before the reversal is posted: the ticks are matched to the original rows. */
  public async untick(
    referenceTypes: string[],
    referenceId: number,
    rows: { accountId?: number }[],
    trx: Knex.Transaction,
  ): Promise<void> {
    const accountIds = [
      ...new Set(rows.map((r) => Number(r.accountId))),
    ].filter(Boolean);
    if (!accountIds.length) return;
    for (const referenceType of referenceTypes) {
      await untickDocumentFromDrafts(
        {
          reconciliationModel: this.reconciliationModel,
          ledgerModel: this.ledgerModel,
        },
        { accountIds, referenceType, referenceId },
        trx,
      );
    }
  }
}
