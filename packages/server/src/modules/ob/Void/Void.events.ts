import { Knex } from 'knex';
import type { VoidDocumentDescriptor } from './VoidDocuments.registry';
import type { DocumentVoid } from './VoidDocument.service';

/**
 * Evenbooks A1: emitted (awaited, inside the void transaction) after a posted document is
 * voided and its reversal is written. Listeners must use the payload `trx`.
 */
/**
 * Why a void happened, when it is not a user's choice. `provider_refund`: the money already went
 * back at the payment provider (RefundSettlement), so nothing is left to refund there.
 */
export type VoidCause = 'provider_refund';

export const OB_DOCUMENT_VOIDED_EVENT = 'ob.document.voided';

export interface ObDocumentVoidedPayload {
  descriptor: VoidDocumentDescriptor;
  documentId: number;
  void: DocumentVoid;
  trx: Knex.Transaction;
  /** Why the document was voided, when a caller says so (see `VoidDocumentOptions.cause`). */
  cause?: VoidCause;
}
