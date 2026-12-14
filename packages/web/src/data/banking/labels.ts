/** Friendly names of engine reference types (QuickBooks words). */
export const REFERENCE_TYPE_LABELS: Record<string, string> = {
  SaleInvoice: 'Invoice',
  PaymentReceive: 'Payment',
  Bill: 'Bill',
  BillPayment: 'Bill payment',
  Expense: 'Expense',
  ManualJournal: 'Journal entry',
  CashflowTransaction: 'Bank transaction',
  BankDeposit: 'Deposit',
  CreditCardCredit: 'Credit card credit',
  BankFeedPosting: 'Bank feed',
};

export function referenceTypeLabel(type: string | null | undefined): string {
  if (!type) return '';
  return REFERENCE_TYPE_LABELS[type] ?? type.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/**
 * "Matched · Invoice INV-2001". Records without a label are ones the engine created itself (the
 * payment of a matched invoice), so they are not counted as separate matches.
 */
export function matchLabel(matches: { label?: string | null }[]): string {
  const named = matches.filter((m) => m.label);
  if (named.length === 1) return `Matched · ${named[0]!.label}`;
  const n = named.length || matches.length;
  return `Matched · ${n} record${n === 1 ? '' : 's'}`;
}
