/** Evenbooks C1 reconcile helpers (pure, unit-tested). */

export interface RefRow {
  referenceType: string;
  referenceId: number;
}

export interface DraftKey extends RefRow {
  index?: number | null;
}

/** `${referenceType}:${referenceId}`: one source document. */
export const refOf = (r: RefRow) =>
  `${r.referenceType}:${Number(r.referenceId)}`;

/**
 * Documents to leave out of the reconciliation report's uncleared lists (QuickBooks hides voided
 * items): voided documents whose rows (the original and its same-date reversal, net zero) are
 * neither cleared nor reconciled. If any row of a voided document is cleared, all its rows stay, so
 * the cleared balance and the register still tie out.
 */
export function hiddenVoidedRefs<T extends RefRow>(
  rows: T[],
  voidedRefs: Set<string>,
  isClearedOrReconciled: (row: T) => boolean,
): Set<string> {
  const hidden = new Set<string>();
  const kept = new Set<string>();
  for (const r of rows) {
    const ref = refOf(r);
    if (!voidedRefs.has(ref)) continue;
    if (isClearedOrReconciled(r)) kept.add(ref);
    else hidden.add(ref);
  }
  for (const ref of kept) hidden.delete(ref);
  return hidden;
}

/** Splits a reconcile draft into the ticks to keep and the ticks of the given document. */
export function untickReference<T extends DraftKey>(
  draft: T[] | null | undefined,
  referenceType: string,
  referenceId: number,
): { kept: T[]; removed: T[] } {
  const kept: T[] = [];
  const removed: T[] = [];
  for (const k of draft || []) {
    if (
      k.referenceType === referenceType &&
      Number(k.referenceId) === Number(referenceId)
    ) {
      removed.push(k);
    } else {
      kept.push(k);
    }
  }
  return { kept, removed };
}
