/**
 * Account form rules (spec 4.4), pure. Lengths follow the engine's `CreateAccountDTO`: name 3-255 characters,
 * number 3-6 characters when given.
 */
import type { Account, AccountInput, DetailType } from '@/data/types';
import { accountCurrency } from '@/features/currencies/fx-model';

export interface AccountFormValues {
  name: string;
  code: string;
  accountType: string;
  detailType: string;
  isSub: boolean;
  parentId: string;
  description: string;
  /** M8-FX: currency code for cash, bank and credit card accounts; '' = home. */
  currency: string;
}

export const emptyAccount = (accountType = 'expense'): AccountFormValues => ({
  name: '',
  code: '',
  accountType,
  detailType: '',
  isSub: false,
  parentId: '',
  description: '',
  currency: '',
});

export const accountToForm = (a: Account): AccountFormValues => ({
  name: a.name,
  code: a.code,
  accountType: a.accountType,
  detailType: a.detailType ?? '',
  isSub: Boolean(a.parentId),
  parentId: a.parentId ?? '',
  description: a.description,
  currency: a.currency ?? '',
});

/** `numbersRequired`: the company turned on account numbers (Settings → Advanced, G27). */
export function validateAccount(
  v: AccountFormValues,
  opts: { numbersRequired?: boolean } = {},
): Record<string, string> {
  const errs: Record<string, string> = {};
  const name = v.name.trim();
  if (!name) errs.name = 'Enter an account name';
  else if (name.length < 3) errs.name = 'Account names need at least 3 characters';
  else if (name.length > 255) errs.name = 'Account names can be at most 255 characters';
  else if (name.includes(':')) errs.name = 'Account names can’t contain a colon';
  const code = v.code.trim();
  if (code && (code.length < 3 || code.length > 6)) errs.code = 'Account numbers are 3 to 6 characters';
  else if (!code && opts.numbersRequired) errs.code = 'Enter an account number';
  if (!v.accountType) errs.accountType = 'Choose an account type';
  if (v.isSub && !v.parentId) errs.parentId = 'Choose the parent account';
  return errs;
}

/** `home`: the company's home currency (picking it is the same as leaving the currency blank). */
export function toAccountInput(v: AccountFormValues, home = ''): AccountInput {
  return {
    name: v.name.trim(),
    code: v.code.trim(),
    accountType: v.accountType,
    detailType: v.detailType || null,
    parentId: v.isSub && v.parentId ? v.parentId : null,
    description: v.description.trim(),
    currency: accountCurrency(v.accountType, v.currency, home),
  };
}

/**
 * Switches the account type. A parent is kept only when it is still a valid choice for the new type
 * (sub-accounts must share their parent's type), so a stale parent can't be saved.
 */
export function changeAccountType(
  v: AccountFormValues,
  accountType: string,
  parentIds: readonly string[],
  detailType: string,
): AccountFormValues {
  return {
    ...v,
    accountType,
    detailType,
    parentId: v.parentId && parentIds.includes(v.parentId) ? v.parentId : '',
  };
}

/** Detail types allowed for an engine account type. */
export const detailTypesFor = (all: DetailType[], accountType: string) =>
  all.filter((d) => d.accountTypes.includes(accountType));

/** The detail type a new account of this type starts with: the engine's default for it, else the first allowed. */
export function defaultDetailType(all: DetailType[], accountType: string): string {
  const allowed = detailTypesFor(all, accountType);
  return (allowed.find((d) => d.isDefaultFor.includes(accountType)) ?? allowed[0])?.key ?? '';
}
