/**
 * Credit card credit rules (M8 P2, G20): a refund onto a credit card, with category lines. Pure, integer cents.
 * The category grid is the Expense one (`features/expenses/PurchaseGrids.tsx`), so its rows are `CategoryRow`s.
 */
import type { Account } from '@/data/types';
import type { CardCreditInput } from '@/data/money/types';
import { categoryCents, lineProblems, type CategoryRow } from '@/features/expenses/purchase-lines';

const used = (r: CategoryRow) => Boolean(r.accountId || r.description.trim() || r.amount.trim());

/** Credit card accounts the credit can go on (active only). */
export const cardAccounts = (accounts: Account[]) =>
  accounts.filter((a) => a.active && a.accountType === 'credit-card');

/** Accounts a category line may use: not the card itself, A/R or A/P (the engine refuses those). */
export function categoryAccountAllowed(a: Account, cardAccountId: string): boolean {
  return (
    a.active &&
    a.id !== cardAccountId &&
    a.accountType !== 'accounts-receivable' &&
    a.accountType !== 'accounts-payable'
  );
}

export interface CardCreditDraft {
  cardAccountId: string;
  creditDate: string;
  rows: CategoryRow[];
}

/** Field → message for what blocks saving; empty when valid. */
export function cardCreditProblems(d: CardCreditDraft): Record<string, string> {
  const errs: Record<string, string> = {};
  if (!d.cardAccountId) errs.cardAccountId = 'Choose the credit card account';
  if (!d.creditDate) errs.creditDate = 'Enter the date of the credit';
  const lines = lineProblems(d.rows);
  if (lines.length) errs.lines = lines.map((p) => p.message).join('. ');
  else if (d.rows.some((r) => used(r) && r.accountId === d.cardAccountId))
    errs.lines = 'A category line can’t use the credit card account itself';
  return errs;
}

export const cardCreditTotal = (rows: CategoryRow[]) => rows.reduce((s, r) => s + categoryCents(r), 0);

export function toCardCreditInput(
  d: CardCreditDraft & { payeeId: string; referenceNo: string; memo: string },
): CardCreditInput {
  return {
    cardAccountId: d.cardAccountId,
    payeeId: d.payeeId || null,
    creditDate: d.creditDate,
    referenceNo: d.referenceNo.trim(),
    memo: d.memo.trim(),
    lines: d.rows.filter(used).map((r) => ({
      accountId: r.accountId,
      description: r.description.trim(),
      amount: categoryCents(r),
    })),
  };
}
