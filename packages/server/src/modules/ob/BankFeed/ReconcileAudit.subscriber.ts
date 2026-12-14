import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';

/** Evenbooks C1: finishing and undoing a reconciliation are written to the audit log (gap B4). */
@Injectable()
export class ReconcileAuditSubscriber {
  constructor(private readonly auditLog: AuditLogService) {}

  @OnEvent(events.bankReconciliation.onFinished, { suppressErrors: false })
  async onFinished({ reconciliation, trx }: any) {
    await this.auditLog.record({
      trx,
      action: 'reconciled',
      subject: 'BankReconciliation',
      subjectId: reconciliation.id,
      metadata: {
        accountId: reconciliation.accountId,
        endDate: reconciliation.endDate,
        endingBalance: reconciliation.endingBalance,
      },
    });
  }

  @OnEvent(events.bankReconciliation.onUndone, { suppressErrors: false })
  async onUndone({ reconciliation, voidedReconciliationIds, trx }: any) {
    await this.auditLog.record({
      trx,
      action: 'reconciliation_undone',
      subject: 'BankReconciliation',
      subjectId: reconciliation.id,
      metadata: {
        accountId: reconciliation.accountId,
        endDate: reconciliation.endDate,
        voidedReconciliationIds: voidedReconciliationIds ?? [],
      },
    });
  }
}
