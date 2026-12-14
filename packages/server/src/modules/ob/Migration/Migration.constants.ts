/**
 * Evenbooks M2 opening-balance journal identifiers. Kept in a dependency-free file so modules outside
 * Migration (bill approvals, tie-out) can read them without importing the Migration services, which
 * would create an import cycle (see BillApprovals/ImportedBills.wiring.spec.ts).
 */
export const OPENING_JOURNAL_EXTERNAL_ID = 'opening-balance';
export const OPENING_JOURNAL_NUMBER = 'OPENING-BALANCE';
