/**
 * Evenbooks C1: the bank accounts a cashflow transaction moves money on.
 *
 * Every one has its own account (`cashflowAccountId`). A transfer has a second bank account
 * (`creditAccountId`), where the same amount moves the other way. Each of the two accounts gets a line
 * in its own feed, so a transfer is matched once per account and never twice on the same one.
 */
export interface CashflowSides {
  cashflowAccountId: number;
  creditAccountId: number;
  currencyCode?: string | null;
  /** Money out of the transaction's own account. */
  isCashCredit: boolean;
  creditAccount?: { currencyCode?: string | null } | null;
}

/**
 * Which way the transaction moves money on an account: `debit` in, `credit` out; null when it does not
 * touch the account. Null too for the second account when it is kept in another currency: the
 * transaction does not record the amount that moved there.
 */
export function cashflowNormalOn(
  transaction: CashflowSides,
  accountId: number,
): 'debit' | 'credit' | null {
  if (Number(transaction.cashflowAccountId) === Number(accountId)) {
    return transaction.isCashCredit ? 'credit' : 'debit';
  }
  if (Number(transaction.creditAccountId) !== Number(accountId)) return null;

  const other = transaction.creditAccount?.currencyCode;
  if (other && transaction.currencyCode && other !== transaction.currencyCode) {
    return null;
  }
  return transaction.isCashCredit ? 'debit' : 'credit';
}
