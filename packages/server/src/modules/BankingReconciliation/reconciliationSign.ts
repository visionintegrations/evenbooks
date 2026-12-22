import { ACCOUNT_TYPE } from '@/constants/accounts';

/**
 * What a ledger line adds to the statement balance of its account.
 *
 * A bank statement shows money held, so money in (debit) increases it. A credit
 * card statement shows the amount owed as a positive number, so a charge
 * (credit) increases it and a payment or a credit (debit) decreases it.
 */
export function reconciliationMovement(
  accountType: string,
  line: { debit?: number | null; credit?: number | null },
): number {
  const debit = Number(line.debit ?? 0);
  const credit = Number(line.credit ?? 0);

  return accountType === ACCOUNT_TYPE.CREDIT_CARD
    ? credit - debit
    : debit - credit;
}
