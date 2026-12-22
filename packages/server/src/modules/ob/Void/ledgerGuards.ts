/**
 * Evenbooks (A1, M7e): the bank checks every reversal of posted ledger rows must pass, shared by the
 * A1 document void and the M7d processing-fee void so they cannot drift apart. Each caller supplies its
 * own error codes. See docs/evenbooks/design/m7e-portal-finish.md section 2.
 */
import { HttpStatus } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';

export interface LedgerRowsRef {
  /** `reference_type` values of the document's ledger rows. */
  glTypes: string[];
  referenceId: number;
  /** Ids of the document's ledger rows (already locked by the caller). */
  glIds: number[];
}

export interface LedgerGuardCodes {
  reconciled: { code: string; message: string };
  matched: { code: string; message: string };
  /** Skipped when absent (a document that can never come from a bank-feed line). */
  categorized?: { code: string; message: string };
  /** HTTP status of the refusals; the A1 codes keep the engine default (400). */
  status?: HttpStatus;
}

/**
 * Refuses when the document is matched to a bank transaction, was created from a bank-feed line
 * (when `codes.categorized` is given) or any of its ledger rows is in a bank reconciliation.
 *
 * Lock order of every reversal: the document, the reconciliations in progress
 * (`ReconciliationLinksService.lockDrafts`), the ledger rows, then the reconciliation links read here.
 * Finishing a reconciliation takes the last three in the same order.
 */
export async function assertLedgerRowsUnlocked(
  trx: Knex.Transaction,
  ref: LedgerRowsRef,
  codes: LedgerGuardCodes,
): Promise<void> {
  const matched = await trx('matchedBankTransactions')
    .whereIn('referenceType', ref.glTypes)
    .where('referenceId', ref.referenceId)
    .first('id');
  if (matched) {
    throw new ServiceError(
      codes.matched.code,
      codes.matched.message,
      null,
      codes.status,
    );
  }
  if (codes.categorized) {
    const categorized = await trx('uncategorizedCashflowTransactions')
      .whereIn('categorizeRefType', ref.glTypes)
      .where('categorizeRefId', ref.referenceId)
      .first('id');
    if (categorized) {
      throw new ServiceError(
        codes.categorized.code,
        codes.categorized.message,
        null,
        codes.status,
      );
    }
  }
  if (ref.glIds.length) {
    const reconciled = await trx('bankReconciliationTransactions')
      .whereIn('accountTransactionId', ref.glIds)
      .forUpdate()
      .first('reconciliationId');
    if (reconciled) {
      throw new ServiceError(
        codes.reconciled.code,
        codes.reconciled.message,
        { reconciliationId: reconciled.reconciliationId },
        codes.status,
      );
    }
  }
}
