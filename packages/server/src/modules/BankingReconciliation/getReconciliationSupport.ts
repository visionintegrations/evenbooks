import { ACCOUNT_TYPE } from '@/constants/accounts';
import type { Account } from '@/modules/Accounts/models/Account.model';
import { ERRORS } from './constants';

/** Account types that receive a statement to reconcile against. */
const RECONCILABLE_ACCOUNT_TYPES: string[] = [
  ACCOUNT_TYPE.BANK,
  ACCOUNT_TYPE.CREDIT_CARD,
];

export function getReconciliationSupport(
  account: Pick<Account, 'accountType' | 'currencyCode'>,
  baseCurrency?: string,
) {
  if (!RECONCILABLE_ACCOUNT_TYPES.includes(account.accountType)) {
    return {
      isSupported: false,
      errorCode: ERRORS.BANK_RECONCILIATION_ACCOUNT_INVALID,
      unsupportedReason:
        'Reconciliation is only available for bank and credit card accounts.',
    };
  }
  if (baseCurrency && account.currencyCode !== baseCurrency) {
    return {
      isSupported: false,
      errorCode: ERRORS.BANK_RECONCILIATION_FOREIGN_CURRENCY_NOT_SUPPORTED,
      unsupportedReason:
        'Reconciliation is not supported for foreign currency accounts yet.',
    };
  }
  return { isSupported: true, errorCode: null, unsupportedReason: null };
}
