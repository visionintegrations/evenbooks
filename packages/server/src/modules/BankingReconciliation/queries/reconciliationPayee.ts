/**
 * Resolves the payee (customer or vendor display name) shown on a reconciliation row.
 *
 * A row carries the contact of its own ledger line. When the lines of one document that reach the account
 * name more than one contact, no single payee is right, so the rows of that document get null. Lines
 * without a contact (transfers, plain journals) also get null.
 */
export interface PayeeLine {
  referenceType: string;
  referenceId: number;
  contactId?: number | null;
}

const refKey = (l: PayeeLine) => `${l.referenceType}:${l.referenceId}`;

/** Distinct contact ids worth loading (one batched query). */
export const payeeContactIds = (lines: PayeeLine[]): number[] =>
  Array.from(
    new Set(
      lines.map((l) => l.contactId).filter((id): id is number => Boolean(id)),
    ),
  );

/** Maps `referenceType:referenceId` to the single payee name, or null when none or several. */
export const buildPayeeByReference = (
  lines: PayeeLine[],
  namesById: Map<number, string>,
): Map<string, string | null> => {
  const contactsByRef = new Map<string, Set<number>>();
  for (const l of lines) {
    if (!l.contactId) continue;
    const set = contactsByRef.get(refKey(l)) ?? new Set<number>();
    set.add(l.contactId);
    contactsByRef.set(refKey(l), set);
  }
  const out = new Map<string, string | null>();
  for (const [ref, ids] of contactsByRef) {
    out.set(ref, ids.size === 1 ? (namesById.get([...ids][0]!) ?? null) : null);
  }
  return out;
};
