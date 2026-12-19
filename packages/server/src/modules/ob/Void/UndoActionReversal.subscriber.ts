/**
 * Evenbooks C1u (PR 2): two engine undo actions reverse the ledger instead of deleting it.
 *
 * - Cancel invoice write-off: the open `InvoiceWriteOff` rows get a same-date reversal, so write-off ->
 *   cancel -> write-off -> cancel keeps every row and nets to zero. The engine still resets the
 *   invoice's written-off fields and checks the transactions lock on the write-off date.
 * - Remove an allocated landed cost: the closing date / transactions lock is checked on the target
 *   bill's date (the engine had no check), then the `LandedCost` rows get a same-date reversal. The
 *   allocation rows and the landed-cost inventory transactions are still removed by the engine (they
 *   are allocation metadata and subledger; the cost job recomputes the item cost as before).
 *
 * Two removals of the same landed cost can both pass the engine's existence check (it runs outside
 * the transaction). The second one finds the rows already reversed by the first and is refused, so
 * the whole second removal rolls back (no second audit entry, no second allocated-amount decrement).
 *
 * The engine's GL delete handlers for both are removed upstream (see the git history).
 * See docs/evenbooks/design/c1-undo-as-reversal.md.
 */
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { ISaleInvoiceWrittenOffCanceledPayload } from '@/modules/SaleInvoices/SaleInvoice.types';
import { billLandedCostEvents } from '@/modules/EE/BillLandedCosts/BillLandedCosts.events';
import { IAllocatedLandedCostDeletedPayload } from '@/modules/EE/BillLandedCosts/types/BillLandedCosts.types';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { LedgerReversalService } from './LedgerReversal.service';

export const WRITEOFF_REFERENCE = 'InvoiceWriteOff';
export const LANDED_COST_REFERENCE = 'LandedCost';

@Injectable()
export class UndoActionReversalSubscriber {
  constructor(
    private readonly reversal: LedgerReversalService,
    private readonly lockingGuard: TransactionsLockingGuard,
    private readonly auditLog: AuditLogService,
  ) {}

  @OnEvent(events.saleInvoice.onWrittenoffCanceled, { suppressErrors: false })
  async reverseWriteoffOnCancel({
    saleInvoice,
    trx,
  }: ISaleInvoiceWrittenOffCanceledPayload) {
    await this.reversal.reverseOpenRows(
      WRITEOFF_REFERENCE,
      saleInvoice.id,
      trx,
      { lockGroup: TransactionsLockingGroup.Sales },
    );
  }

  @OnEvent(billLandedCostEvents.onDeleted, { suppressErrors: false })
  async reverseLandedCostOnDelete({
    oldBillLandedCost,
    billId,
    trx,
  }: IAllocatedLandedCostDeletedPayload) {
    const bill = await trx('bills').where('id', billId).first('billDate');
    if (!bill) {
      throw new ServiceError(
        'LANDED_COST_BILL_NOT_FOUND',
        'The bill of this landed cost was not found.',
      );
    }
    await this.lockingGuard.transactionsLockingGuard(
      bill.billDate,
      TransactionsLockingGroup.Purchases,
    );
    const result = await this.reversal.reverseOpenRows(
      LANDED_COST_REFERENCE,
      oldBillLandedCost.id,
      trx,
      { lockGroup: TransactionsLockingGroup.Purchases },
    );
    // Rows exist but nothing is open: another request already removed this landed cost.
    if (result.reversedEntries === 0 && result.sourceRows > 0) {
      throw new ServiceError(
        'LANDED_COST_ALREADY_REMOVED',
        'This landed cost was already removed.',
      );
    }
    await this.auditLog.record({
      trx,
      action: 'landed_cost_removed',
      subject: AbilitySubject.Bill,
      subjectId: billId,
      metadata: {
        landedCostId: oldBillLandedCost.id,
        amount: oldBillLandedCost.amount,
        fromTransactionType: oldBillLandedCost.fromTransactionType,
        fromTransactionId: oldBillLandedCost.fromTransactionId,
        reversedEntries: result.reversedEntries,
      },
    });
  }
}
