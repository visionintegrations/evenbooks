/**
 * Transfer and Pay down credit card rules (M8 P2, G11 / G20). Pure. The engine guard (`ob/transfers`) checks the
 * same things; the form checks them first so the user sees them on the field.
 */
import type { Account } from '@/data/types';
import type { TransferInput, TransferKind } from '@/data/money/types';
import { parseMoney } from '@/lib/money';

/** Account types money can move between: bank, cash and credit card. */
export const TRANSFER_ACCOUNT_TYPES = ['bank', 'cash', 'credit-card'];
/** Pay down credit card: paid from a bank or cash account, into a credit card. */
export const PAY_FROM_TYPES = ['bank', 'cash'];
export const CARD_TYPES = ['credit-card'];

/**
 * Accounts offered on one side of the form, active only. Undeposited Funds (a cash account the engine keeps for
 * payments not yet banked) is left out: money reaches it through payments and leaves it through a bank deposit.
 */
export function transferAccounts(
  accounts: Account[],
  kind: TransferKind,
  side: 'from' | 'to',
  undepositedId: string | null,
): Account[] {
  const types = kind === 'transfer' ? TRANSFER_ACCOUNT_TYPES : side === 'from' ? PAY_FROM_TYPES : CARD_TYPES;
  return accounts.filter((a) => a.active && a.id !== undepositedId && types.includes(a.accountType));
}

export interface TransferDraft {
  kind: TransferKind;
  date: string;
  fromAccountId: string;
  toAccountId: string;
  amountText: string;
  memo: string;
}

/** Field → message for what blocks saving; empty when valid. */
export function transferProblems(d: TransferDraft): Record<string, string> {
  const errs: Record<string, string> = {};
  const card = d.kind === 'pay_down_credit_card';
  if (!d.fromAccountId)
    errs.fromAccountId = card
      ? 'Choose the bank account the payment comes from'
      : 'Choose an account to move money from';
  if (!d.toAccountId)
    errs.toAccountId = card ? 'Choose the credit card you are paying' : 'Choose an account to move money to';
  if (d.fromAccountId && d.fromAccountId === d.toAccountId)
    errs.toAccountId = 'The two accounts must be different';
  if (!d.date) errs.date = 'Enter a date';
  // parseMoney rounds to whole cents, so the engine never sees more than two decimals.
  const text = d.amountText.trim();
  const cents = text ? parseMoney(text) : null;
  if (cents === null || cents <= 0) errs.amount = 'Enter an amount more than zero';
  return errs;
}

/**
 * fx-3b: the transfer's foreign currency (one side foreign, or both in the same one), null between home accounts.
 * Two different foreign currencies can't be moved between yet (the engine refuses them too).
 */
export function transferCurrency(
  from: Pick<Account, 'currency'> | undefined,
  to: Pick<Account, 'currency'> | undefined,
  home: string,
): { currency: string | null; problem: string | null } {
  const foreign = (a?: Pick<Account, 'currency'>) => {
    const c = (a?.currency ?? '').toUpperCase();
    return c && home && c !== home.toUpperCase() ? c : null;
  };
  const f = foreign(from);
  const t = foreign(to);
  if (f && t && f !== t)
    return {
      currency: null,
      problem: `Money can’t move between two other currencies (${f} and ${t}) yet. Transfer through a ${home} account.`,
    };
  return { currency: f ?? t, problem: null };
}

export function toTransferInput(d: TransferDraft): TransferInput {
  return {
    kind: d.kind,
    date: d.date,
    fromAccountId: d.fromAccountId,
    toAccountId: d.toAccountId,
    amount: parseMoney(d.amountText.trim()) ?? 0,
    memo: d.memo.trim(),
  };
}
