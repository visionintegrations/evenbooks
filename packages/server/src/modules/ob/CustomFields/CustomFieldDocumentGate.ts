import { HttpStatus, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { VoidedDocumentEditGuardSubscriber } from '../Void/VoidedDocumentEditGuard.subscriber';
import { VOID_DOCUMENTS_BY_TYPE } from '../Void/VoidDocuments.registry';
import {
  CUSTOM_FIELD_ERROR_MESSAGES,
  CustomFieldEntityType,
} from './customFields.utils';

interface DocumentGate {
  table: string;
  dateColumn: string;
  /** Engine locking group the document's edits are checked against; null when edits are not date-locked. */
  lockGroup: TransactionsLockingGroup | null;
}

/** Estimates do not post and are not voidable; the engine does not date-lock their edits either. */
const NON_POSTING_DOCUMENTS: Partial<
  Record<CustomFieldEntityType, DocumentGate>
> = {
  SaleEstimate: {
    table: 'salesEstimates',
    dateColumn: 'estimateDate',
    lockGroup: null,
  },
};

const gateFor = (type: CustomFieldEntityType): DocumentGate | null => {
  const voidable = VOID_DOCUMENTS_BY_TYPE.get(type);
  if (voidable) {
    return {
      table: voidable.table,
      dateColumn: voidable.dateColumn,
      lockGroup: voidable.lockGroup,
    };
  }
  return NON_POSTING_DOCUMENTS[type] ?? null;
};

/**
 * Evenbooks M7.4a: writing custom field values on a document goes through the same gate as editing the
 * document. Inside the write transaction it locks the document row, refuses a voided document (A1 void
 * marker) and applies the closing date (with the A1 override headers, through the engine's
 * TransactionsLockingGuard and the closing-date hook). Contacts and items are not gated.
 */
@Injectable()
export class CustomFieldDocumentGate {
  constructor(
    private readonly voids: VoidedDocumentEditGuardSubscriber,
    private readonly locking: TransactionsLockingGuard,
  ) {}

  public isGated(type: CustomFieldEntityType) {
    return gateFor(type) !== null;
  }

  public async assertWritable(
    type: CustomFieldEntityType,
    id: number,
    trx: Knex.Transaction,
  ): Promise<void> {
    const gate = gateFor(type);
    if (!gate) return;
    const row = await trx(gate.table)
      .where('id', id)
      .forUpdate()
      .first('id', gate.dateColumn);
    if (!row) {
      throw new ServiceError(
        'CUSTOM_FIELD_ENTITY_NOT_FOUND',
        CUSTOM_FIELD_ERROR_MESSAGES.CUSTOM_FIELD_ENTITY_NOT_FOUND,
        undefined,
        HttpStatus.NOT_FOUND,
      );
    }
    await this.voids.assertNotVoided(type, id, trx);
    if (gate.lockGroup) {
      await this.locking.transactionsLockingGuard(
        row[gate.dateColumn],
        gate.lockGroup,
      );
    }
  }
}
