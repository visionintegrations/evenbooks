import type { PlannedReceipt, PoDocumentType } from './PurchaseOrders.utils';

/**
 * Evenbooks M7-3c: the purchase order lines an Evenbooks bill/expense create or edit is
 * receiving. Keyed by the engine DTO object, which the engine passes unchanged to its
 * `onCreating`/`onCreated`/`onEditing`/`onEdited` events (same pattern as B3).
 */
export interface PendingReceipts {
  documentType: PoDocumentType;
  vendorId: number;
  receipts: PlannedReceipt[];
  /** Number of document lines the wrapper appended (always the last lines). */
  appendedCount: number;
}

export const pendingReceipts = new WeakMap<object, PendingReceipts>();
