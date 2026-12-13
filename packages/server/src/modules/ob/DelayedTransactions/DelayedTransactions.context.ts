/**
 * Evenbooks B3: the delayed documents an Evenbooks invoice create/edit is pulling in.
 * Keyed by the invoice DTO object, which the engine passes unchanged to its
 * `onCreating`/`onCreated`/`onEditing`/`onEdited` events.
 */
export interface PendingDelayedLink {
  ids: number[];
  /** `updated_at` (ms) of each document when the wrapper read its lines. */
  versions: Map<number, number>;
  /** Number of invoice entries the wrapper appended (always the last entries). */
  appendedCount: number;
}

export const pendingDelayedLinks = new WeakMap<object, PendingDelayedLink>();

export const versionOf = (v: Date | string | null | undefined) =>
  v ? new Date(v).getTime() : 0;
