import { Knex } from 'knex';
import type { VoidDocumentDescriptor } from './VoidDocuments.registry';
import type { DocumentVoid } from './VoidDocument.service';

/**
 * Evenbooks A1: emitted (awaited, inside the void transaction) after a posted document is
 * voided and its reversal is written. Listeners must use the payload `trx`.
 */
export const OB_DOCUMENT_VOIDED_EVENT = 'ob.document.voided';

export interface ObDocumentVoidedPayload {
  descriptor: VoidDocumentDescriptor;
  documentId: number;
  void: DocumentVoid;
  trx: Knex.Transaction;
}
