/** M7-3a 1099 screens: small pure helpers (tested in vendor-1099-logic.test.ts). */
import type { Account } from '@/data/types';

/** The account types whose payments can count for 1099 (expense root type, as on the server). */
export const EXPENSE_TYPES = ['expense', 'other-expense', 'cost-of-goods-sold'];

export const isExpenseAccount = (a: Account) => EXPENSE_TYPES.includes(a.accountType);

/** Last year until mid-February (1099s are prepared early in the year), otherwise this year. */
export function defaultTaxYear(todayIso: string): number {
  const year = Number(todayIso.slice(0, 4));
  const monthDay = todayIso.slice(5, 10);
  return monthDay <= '02-15' ? year - 1 : year;
}

/** The years offered in the year picker: this year and the four before it. */
export function taxYearChoices(todayIso: string): number[] {
  const thisYear = Number(todayIso.slice(0, 4));
  return Array.from({ length: 5 }, (_, i) => thisYear - i);
}

export const EXCLUSION_LABELS: Record<string, string> = {
  credit_card: 'Paid by credit card (the card company reports it)',
  voided: 'Voided',
  draft: 'Draft (not published)',
  vendor_credit: 'Vendor credit (not a cash payment)',
};

export const DOCUMENT_LABELS: Record<string, string> = {
  expense: 'Expense',
  bill_payment: 'Bill payment',
  vendor_credit: 'Vendor credit',
};

/** Saves a blob through a temporary link. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
