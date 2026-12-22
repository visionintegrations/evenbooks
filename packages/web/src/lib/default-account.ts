import { getSession } from '@/lib/auth/session';

/**
 * The account a money form starts with: what Settings names, else the one last used on that form (per company,
 * this browser), else a bank account that has money in it (a seeded, never-used bank account does not), else
 * the first bank account, else the first choice.
 */

export type MoneyAccountForm =
  | 'expense'
  | 'check'
  | 'pay-bills'
  | 'credit-memo-refund'
  | 'vendor-credit-refund'
  | 'deposit-refund'
  | 'receive-payment'
  | 'customer-deposit';

interface Choice {
  id: string;
  accountType?: string;
  balance?: number | null;
}

const keyOf = (form: MoneyAccountForm) =>
  `evenbooks.lastAccount.${getSession()?.organizationId ?? ''}.${form}`;

export function lastUsedAccount(form: MoneyAccountForm): string | null {
  try {
    return localStorage.getItem(keyOf(form));
  } catch {
    return null;
  }
}

export function rememberAccount(form: MoneyAccountForm, accountId: string): void {
  try {
    localStorage.setItem(keyOf(form), accountId);
  } catch {
    /* storage off or full: the next form just uses the fallback */
  }
}

/** The id to preselect among `options` ('' when there are none). */
export function defaultMoneyAccount(
  options: Choice[],
  form: MoneyAccountForm,
  settingsAccountId?: string | null,
): string {
  const offered = (id: string | null | undefined) => options.find((a) => a.id === id);
  const banks = options.filter((a) => a.accountType === 'bank');
  const pick =
    offered(settingsAccountId) ??
    offered(lastUsedAccount(form)) ??
    banks.find((a) => Boolean(a.balance)) ??
    banks[0] ??
    options[0];
  return pick?.id ?? '';
}
