/**
 * Evenbooks C1u: pure helpers for undoing bank-feed categorizations and matches by voiding, never
 * deleting. See docs/evenbooks/design/c1-undo-as-reversal.md.
 */

/** Engine reference type of the document `DELETE /banking/categorize/:id` used to delete. */
export const CASHFLOW_REFERENCE = 'CashflowTransaction';

export interface CategorizedLineRef {
  categorizeRefType?: string | null;
  categorizeRefId?: number | null;
}

/** Ids of the cashflow transactions the uncategorized lines point at, each once. */
export function cashflowTransactionsToVoid(
  lines: CategorizedLineRef[] = [],
): number[] {
  const ids = new Set<number>();
  for (const line of lines) {
    if (line.categorizeRefType === CASHFLOW_REFERENCE && line.categorizeRefId) {
      ids.add(Number(line.categorizeRefId));
    }
  }
  return [...ids];
}

/**
 * A match to an invoice or bill makes the engine create a payment for it and link the payment to
 * the line as well. These are the pairs (matched document type, created payment type).
 */
export const MATCH_CREATED_PAYMENTS = [
  {
    documentType: 'SaleInvoice',
    paymentType: 'PaymentReceive',
    entriesTable: 'paymentReceivesEntries',
    paymentKey: 'paymentReceiveId',
    documentKey: 'invoiceId',
  },
  {
    documentType: 'Bill',
    paymentType: 'BillPayment',
    entriesTable: 'billsPaymentsEntries',
    paymentKey: 'billPaymentId',
    documentKey: 'billId',
  },
] as const;

export interface MatchRow {
  referenceType: string;
  referenceId: number;
}

/** One payment entry: payment `paymentId` of `paymentType` pays document `documentId`. */
export interface PaymentApplication {
  paymentType: string;
  paymentId: number;
  documentId: number;
}

/**
 * The payments the match itself created: a payment linked to the line that pays a document also
 * linked to the line (invoice + payment received, or bill + bill payment). A payment the user
 * matched on its own is not in the result.
 */
export function matchCreatedPayments(
  rows: MatchRow[],
  applications: PaymentApplication[],
): MatchRow[] {
  const result: MatchRow[] = [];
  for (const pair of MATCH_CREATED_PAYMENTS) {
    const documents = new Set(
      rows
        .filter((r) => r.referenceType === pair.documentType)
        .map((r) => Number(r.referenceId)),
    );
    if (!documents.size) continue;
    const payments = new Set(
      rows
        .filter((r) => r.referenceType === pair.paymentType)
        .map((r) => Number(r.referenceId)),
    );
    const created = new Set<number>();
    for (const app of applications) {
      if (
        app.paymentType === pair.paymentType &&
        payments.has(Number(app.paymentId)) &&
        documents.has(Number(app.documentId))
      ) {
        created.add(Number(app.paymentId));
      }
    }
    for (const id of created) {
      result.push({ referenceType: pair.paymentType, referenceId: id });
    }
  }
  return result;
}
