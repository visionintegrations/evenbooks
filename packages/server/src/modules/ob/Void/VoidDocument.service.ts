/**
 * Evenbooks (A1): voids a posted document, the QuickBooks way. The document is kept with
 * zeroed amounts (originals in a snapshot) and its ledger rows are reversed on the original
 * date, so nothing posted is ever deleted. See docs/evenbooks/design/a1-void-and-closing-date.md.
 */
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import * as moment from 'moment';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { InventoryTransactionsService } from '@/modules/InventoryCost/commands/InventoryTransactions.service';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { ServiceError } from '@/modules/Items/ServiceError';
import { isMissingTable } from '../BooksClosing/ClosingDate.service';
import {
  VoidDocumentDescriptor,
  VOID_DOCUMENTS_BY_TYPE,
  isDocumentPosted,
} from './VoidDocuments.registry';
import { buildVoidReversal, isBalanced, ledgerTotalsMilli } from './VoidLedger';
import { assertLedgerRowsUnlocked, LedgerGuardCodes } from './ledgerGuards';
import {
  OB_DOCUMENT_VOIDED_EVENT,
  ObDocumentVoidedPayload,
  VoidCause,
} from './Void.events';
import { ReconciliationLinksService } from '@/modules/ob/BankFeed/ReconciliationLinks.service';

export const VOIDS_TABLE = 'obDocumentVoids';

const A1_LEDGER_GUARD_CODES: LedgerGuardCodes = {
  matched: {
    code: 'DOCUMENT_MATCHED_TO_BANK',
    message: 'The document is matched to a bank transaction. Unmatch it first.',
  },
  categorized: {
    code: 'DOCUMENT_FROM_BANK_FEED',
    message:
      'The document was created from a bank-feed line. Uncategorize it instead.',
  },
  reconciled: {
    code: 'DOCUMENT_RECONCILED',
    message:
      'The document belongs to a bank reconciliation. Undo the reconciliation first.',
  },
};

/**
 * C1u: the bank-feed undo voids the document a categorized bank line created. The bank-feed origin
 * check is skipped (the undo is the sanctioned path), and a reconciled row and a transaction matched
 * by another line keep the engine's `BANK_RECONCILIATION_TRANSACTION_LOCKED` and
 * `CANNOT_DELETE_TRANSACTION_MATCHED` refusals, so the uncategorize routes answer as before.
 */
export interface VoidDocumentOptions {
  fromBankFeedUndo?: boolean;
  /** Carried to `OB_DOCUMENT_VOIDED_EVENT` listeners; unset for a user's void. */
  cause?: VoidCause;
}

const BANK_FEED_UNDO_GUARD_CODES: LedgerGuardCodes = {
  // A transaction another line matched (a transfer) keeps the engine's delete refusal code.
  matched: {
    code: 'CANNOT_DELETE_TRANSACTION_MATCHED',
    message:
      'The transaction is matched to another bank transaction. Unmatch it first.',
  },
  reconciled: {
    code: 'BANK_RECONCILIATION_TRANSACTION_LOCKED',
    message:
      'This transaction belongs to a completed reconciliation. Undo the reconciliation before editing or deleting it.',
  },
};

/** The bank checks a void runs, by caller. */
export const voidLedgerGuardCodes = (
  options: VoidDocumentOptions = {},
): LedgerGuardCodes =>
  options.fromBankFeedUndo ? BANK_FEED_UNDO_GUARD_CODES : A1_LEDGER_GUARD_CODES;

export interface DocumentVoid {
  id: number;
  documentType: string;
  documentId: number;
  documentDate: string;
  voidedAt: string;
  voidedBy: number | null;
  reason: string | null;
  reversedEntries: number;
}

@Injectable()
export class VoidDocumentService {
  constructor(
    private readonly uow: UnitOfWork,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    @Inject(AccountTransaction.name)
    private readonly accountTransactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly inventoryTransactions: InventoryTransactionsService,
    private readonly lockingGuard: TransactionsLockingGuard,
    private readonly auditLog: AuditLogService,
    private readonly cls: ClsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly reconciliationLinks: ReconciliationLinksService,
  ) {}

  public async voidDocument(
    descriptor: VoidDocumentDescriptor,
    documentId: number,
    reason?: string | null,
    /** Run inside the caller's transaction (M7c refunds); a new one otherwise. */
    outerTrx?: Knex.Transaction,
    options: VoidDocumentOptions = {},
  ): Promise<DocumentVoid> {
    return this.uow.withTransaction(async (trx) => {
      const id = Number(documentId);
      const doc = await trx(descriptor.table)
        .where('id', id)
        .forUpdate()
        .first();
      if (!doc) {
        throw new ServiceError(
          'DOCUMENT_NOT_FOUND',
          'The document was not found.',
          null,
          HttpStatus.NOT_FOUND,
        );
      }
      const existing = await trx(VOIDS_TABLE)
        .where({ documentType: descriptor.type, documentId: id })
        .first('id');
      if (existing) {
        throw new ServiceError(
          'DOCUMENT_ALREADY_VOIDED',
          'The document is already voided.',
        );
      }
      if (!isDocumentPosted(descriptor, doc)) {
        throw new ServiceError(
          'DOCUMENT_NOT_POSTED',
          'Only posted documents can be voided. Delete the draft instead.',
        );
      }
      // The bank-feed undo skips the descriptor check: it only refuses bank-feed documents.
      const blocked = options.fromBankFeedUndo
        ? null
        : descriptor.dependants?.(doc);
      if (blocked) {
        throw new ServiceError('DOCUMENT_HAS_DEPENDANTS', blocked);
      }
      await assertNoDependantRows(descriptor, id, trx);
      const documentDate = doc[descriptor.dateColumn];

      // Closing date / transactions lock (the override hook applies here too).
      await this.lockingGuard.transactionsLockingGuard(
        documentDate,
        descriptor.lockGroup,
      );

      // Reconciliations in progress, then the ledger rows: the order a finish locks them in.
      await this.reconciliationLinks.lockDrafts(descriptor.glTypes, id, trx);
      const glRows = await this.accountTransactionModel()
        .query(trx)
        .whereIn('referenceType', descriptor.glTypes)
        .where('referenceId', id)
        .forUpdate()
        .withGraphFetched('account');
      const glIds = glRows.map((r) => r.id);

      // Bank match, bank-feed origin and reconciliation (shared with the M7e fee void).
      await assertLedgerRowsUnlocked(
        trx,
        { glTypes: descriptor.glTypes, referenceId: id, glIds },
        voidLedgerGuardCodes(options),
      );
      const tracking = glIds.length
        ? await trx('accountTransactionTrackingCategories').whereIn(
            'accountTransactionId',
            glIds,
          )
        : [];
      const userId = this.cls.get<number>('userId') ?? null;
      const reversal = buildVoidReversal(glRows as any, tracking, userId);

      if (!isBalanced(reversal)) {
        throw new ServiceError(
          'VOID_LEDGER_UNBALANCED',
          'The document ledger entries do not balance; the void was not applied.',
          ledgerTotalsMilli(reversal),
        );
      }
      // Snapshot before mutating anything.
      const lines = {};
      for (const line of descriptor.lines) {
        lines[line.table] = await trx(line.table)
          .where(line.foreignKey, id)
          .where(line.where ?? {});
      }
      const snapshot = {
        document: doc,
        lines,
        ledger: glRows.map(({ account: _account, ...row }: any) => row),
      };

      // A reconciliation in progress drops the document, so its totals stay right.
      await this.reconciliationLinks.untick(
        descriptor.glTypes,
        id,
        glRows,
        trx,
      );
      // 1. Reverse the ledger (adjusts account and contact balances).
      if (reversal.length) {
        await this.ledgerStorage.commit(new Ledger(reversal), trx);
      }
      // 2. Return stock; the engine re-runs the cost job, rewriting COGS.
      if (descriptor.inventoryType) {
        await this.inventoryTransactions.deleteInventoryTransactions(
          id,
          descriptor.inventoryType,
          trx,
        );
      }
      // 3. Unapply payments / refunds.
      await this.unapply(descriptor, doc, id, trx);

      // 4. Zero the document and its lines.
      if (descriptor.zeroColumns.length) {
        await trx(descriptor.table)
          .where('id', id)
          .update(zeroed(descriptor.zeroColumns));
      }
      for (const line of descriptor.lines) {
        await trx(line.table)
          .where(line.foreignKey, id)
          .where(line.where ?? {})
          .update(zeroed(line.zeroColumns));
      }
      // 5. Record the void.
      const voidRow = {
        documentType: descriptor.type,
        documentId: id,
        documentDate: moment(documentDate).format('YYYY-MM-DD'),
        voidedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        voidedBy: userId,
        reason: reason ?? null,
        reversedEntries: reversal.length,
        snapshot: JSON.stringify(snapshot),
      };
      const [voidId] = await trx(VOIDS_TABLE).insert(voidRow);

      await this.auditLog.record({
        trx,
        action: 'voided',
        subject: descriptor.abilitySubject,
        subjectId: id,
        metadata: {
          documentType: descriptor.type,
          number: descriptor.numberColumn ? doc[descriptor.numberColumn] : null,
          amount: descriptor.amountColumn ? doc[descriptor.amountColumn] : null,
          documentDate: voidRow.documentDate,
          reversedEntries: reversal.length,
          reason: reason ?? null,
        },
      });
      const result = toDocumentVoid({ id: voidId, ...voidRow });
      const payload: ObDocumentVoidedPayload = {
        descriptor,
        documentId: id,
        void: result,
        trx,
        ...(options.cause ? { cause: options.cause } : {}),
      };
      await this.eventEmitter.emitAsync(OB_DOCUMENT_VOIDED_EVENT, payload);
      return result;
    }, outerTrx as any);
  }

  private async unapply(
    descriptor: VoidDocumentDescriptor,
    doc: Record<string, any>,
    id: number,
    trx: Knex.Transaction,
  ) {
    const lines = descriptor.unapplyLines;
    if (lines) {
      const rows = await trx(lines.table).where(lines.foreignKey, id);
      for (const row of rows) {
        const amount = Number(row[lines.amountColumn] || 0);
        if (!amount) continue;
        await trx(lines.targetTable)
          .where('id', row[lines.targetForeignKey])
          .decrement(lines.targetColumn, amount);
      }
    }
    const parent = descriptor.unapplyParent;
    if (parent) {
      const amount = Number(doc[parent.amountColumn] || 0);
      if (amount) {
        await trx(parent.targetTable)
          .where('id', doc[parent.parentKey])
          .decrement(parent.targetColumn, amount);
      }
    }
  }

  public async getVoid(
    descriptor: VoidDocumentDescriptor,
    documentId: number,
  ): Promise<DocumentVoid> {
    const row = await this.tenantKnex()(VOIDS_TABLE)
      .where({ documentType: descriptor.type, documentId: Number(documentId) })
      .first();
    if (!row) {
      throw new ServiceError(
        'DOCUMENT_NOT_VOIDED',
        'The document is not voided.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    return toDocumentVoid(row);
  }

  public async listVoids(
    documentType?: string,
    ids?: number[],
    allowedTypes?: string[],
  ): Promise<DocumentVoid[]> {
    if (documentType && !VOID_DOCUMENTS_BY_TYPE.has(documentType)) {
      throw new ServiceError(
        'DOCUMENT_TYPE_INVALID',
        `Unknown document type ${documentType}.`,
      );
    }
    const q = this.tenantKnex()(VOIDS_TABLE).orderBy('id', 'desc');
    if (documentType) q.where('documentType', documentType);
    if (ids?.length) q.whereIn('documentId', ids);
    if (allowedTypes) q.whereIn('documentType', allowedTypes);
    return (await q).map(toDocumentVoid);
  }

  /** Whether the document is voided; false on tenants without the A1 tables. */
  public async isVoided(
    descriptor: VoidDocumentDescriptor,
    documentId: number,
  ): Promise<boolean> {
    try {
      const row = await this.tenantKnex()(VOIDS_TABLE)
        .where({
          documentType: descriptor.type,
          documentId: Number(documentId),
        })
        .first('id');
      return !!row;
    } catch (e) {
      if (isMissingTable(e)) return false;
      throw e;
    }
  }
}

/** Throws DOCUMENT_HAS_DEPENDANTS when a declared dependant row references the document. */
export async function assertNoDependantRows(
  descriptor: VoidDocumentDescriptor,
  id: number,
  trx: Knex.Transaction,
): Promise<void> {
  for (const dep of descriptor.dependantRows ?? []) {
    const value = dep.value ? dep.value(id) : id;
    let row: unknown;
    try {
      row = await trx(dep.table)
        .where(dep.foreignKey, value)
        .where(dep.where ?? {})
        .first('id');
    } catch (e) {
      if (isMissingTable(e)) continue;
      throw e;
    }
    if (row) {
      throw new ServiceError('DOCUMENT_HAS_DEPENDANTS', dep.message);
    }
  }
}

const zeroed = (columns: string[]) =>
  Object.fromEntries(columns.map((c) => [c, 0]));

function toDocumentVoid(row: Record<string, any>): DocumentVoid {
  return {
    id: row.id,
    documentType: row.documentType,
    documentId: row.documentId,
    documentDate: moment(row.documentDate).format('YYYY-MM-DD'),
    voidedAt: moment(row.voidedAt).format('YYYY-MM-DD HH:mm:ss'),
    voidedBy: row.voidedBy ?? null,
    reason: row.reason ?? null,
    reversedEntries: row.reversedEntries,
  };
}
