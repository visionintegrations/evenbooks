import { AsyncLocalStorage } from 'node:async_hooks';
import type { RecurringTxnType } from './RecurringTransactions.types';

/**
 * Evenbooks B4: the run a template generation is creating. The type's `onCreated` subscriber inserts the
 * run row inside the engine's own create transaction, so a duplicate occurrence rolls the create back.
 */
export interface PendingRun {
  templateId: number;
  txnType: RecurringTxnType;
  occurrenceKey: string;
  occurrenceDate: string | null;
  kind: 'scheduled' | 'manual';
  /** Set by the subscriber once the run row is in. */
  txnId?: number;
}

export const pendingRunStore = new AsyncLocalStorage<PendingRun>();
