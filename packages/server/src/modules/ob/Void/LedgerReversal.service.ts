/**
 * Evenbooks C1u (PR 2): reverses the open ledger rows of one reference inside the caller's
 * transaction, with the A1 checks (closing date / transactions lock on each reversal date, bank
 * match and reconciliation, balance). Used where an undo action used to delete ledger rows: cancel
 * invoice write-off and remove an allocated landed cost. See docs/evenbooks/design/c1-undo-as-reversal.md.
 */
import { Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { isBalanced, ledgerTotalsMilli } from './VoidLedger';
import { buildOpenRowsReversal } from './LedgerReversal';
import { assertLedgerRowsUnlocked, LedgerGuardCodes } from './ledgerGuards';
import { ReconciliationLinksService } from '@/modules/ob/BankFeed/ReconciliationLinks.service';

export const LEDGER_REVERSAL_GUARD_CODES: LedgerGuardCodes = {
  matched: {
    code: 'DOCUMENT_MATCHED_TO_BANK',
    message: 'The entry is matched to a bank transaction. Unmatch it first.',
  },
  reconciled: {
    code: 'DOCUMENT_RECONCILED',
    message:
      'The entry belongs to a bank reconciliation. Undo the reconciliation first.',
  },
};

export interface ReverseOpenRowsOptions {
  /** Checks the closing date / transactions lock on every reversal date. */
  lockGroup?: TransactionsLockingGroup;
}

export interface ReverseOpenRowsResult {
  reversedEntries: number;
  dates: string[];
  /** Ledger rows found on the reference (originals plus earlier reversals). */
  sourceRows: number;
}

@Injectable()
export class LedgerReversalService {
  constructor(
    @Inject(AccountTransaction.name)
    private readonly accountTransactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly lockingGuard: TransactionsLockingGuard,
    private readonly cls: ClsService,
    private readonly reconciliationLinks: ReconciliationLinksService,
  ) {}

  public async reverseOpenRows(
    referenceType: string,
    referenceId: number,
    trx: Knex.Transaction,
    options: ReverseOpenRowsOptions = {},
  ): Promise<ReverseOpenRowsResult> {
    await this.reconciliationLinks.lockDrafts(
      [referenceType],
      referenceId,
      trx,
    );
    const glRows = await this.accountTransactionModel()
      .query(trx)
      .where('referenceType', referenceType)
      .where('referenceId', referenceId)
      .forUpdate()
      .withGraphFetched('account');
    const glIds = glRows.map((r) => r.id);
    const tracking = glIds.length
      ? await trx('accountTransactionTrackingCategories').whereIn(
          'accountTransactionId',
          glIds,
        )
      : [];
    const userId = this.cls.get<number>('userId') ?? null;
    const reversal = buildOpenRowsReversal(glRows as any, tracking, userId);
    if (!reversal.length)
      return { reversedEntries: 0, dates: [], sourceRows: glRows.length };

    const dates = [...new Set(reversal.map((e) => String(e.date)))].sort();
    if (options.lockGroup) {
      for (const date of dates) {
        await this.lockingGuard.transactionsLockingGuard(
          date,
          options.lockGroup,
        );
      }
    }
    await assertLedgerRowsUnlocked(
      trx,
      { glTypes: [referenceType], referenceId, glIds },
      LEDGER_REVERSAL_GUARD_CODES,
    );
    if (!isBalanced(reversal)) {
      throw new ServiceError(
        'VOID_LEDGER_UNBALANCED',
        'The ledger entries do not balance; the reversal was not applied.',
        ledgerTotalsMilli(reversal),
      );
    }
    await this.ledgerStorage.commit(new Ledger(reversal), trx);
    return {
      reversedEntries: reversal.length,
      dates,
      sourceRows: glRows.length,
    };
  }
}
