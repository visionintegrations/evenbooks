/**
 * Evenbooks M7.2: the time entries an Evenbooks invoice create/edit is pulling in. Keyed by
 * the invoice DTO object, which the engine passes unchanged to its invoice events (same
 * pattern as B3 delayed charges).
 */
export interface PendingTimeLink {
  /** Time activity ids, in line order. */
  ids: number[];
  /** `updated_at` (ms) of each entry when the wrapper read it. */
  versions: Map<number, number>;
  /** Invoice entry `index` of each pulled entry, aligned with `ids`. */
  indexes: number[];
}

export const pendingTimeLinks = new WeakMap<object, PendingTimeLink>();

export const versionOf = (v: Date | string | null | undefined) =>
  v ? new Date(v).getTime() : 0;
