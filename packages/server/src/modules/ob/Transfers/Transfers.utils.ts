/**
 * Evenbooks M8 P2: the engine-side guard for Transfer and Pay down credit card.
 * The upstream cashflow create path checks only the to-account type; this closes the rest
 * (from = to, from-account type, amount, home currency). See
 * docs/evenbooks/design/m8-p2-money-movement.md, sections 2.2, 2.3 and 7.
 */
import { ServiceError } from '@/modules/Items/ServiceError';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { isFixedAmount } from '@/modules/ob/CreditCardCredits/CreditCardCredits.utils';

export type TransferKind = 'transfer' | 'pay_down_credit_card';

export enum TransferError {
  TRANSFER_SAME_ACCOUNT = 'TRANSFER_SAME_ACCOUNT',
  TRANSFER_AMOUNT_INVALID = 'TRANSFER_AMOUNT_INVALID',
  TRANSFER_FROM_ACCOUNT_INVALID = 'TRANSFER_FROM_ACCOUNT_INVALID',
  TRANSFER_TO_ACCOUNT_INVALID = 'TRANSFER_TO_ACCOUNT_INVALID',
  TRANSFER_CURRENCY_UNSUPPORTED = 'TRANSFER_CURRENCY_UNSUPPORTED',
}

const MESSAGES: Record<TransferError, string> = {
  TRANSFER_SAME_ACCOUNT:
    'Transfer funds from and to must be different accounts.',
  TRANSFER_AMOUNT_INVALID:
    'The amount must be more than zero with at most two decimals.',
  TRANSFER_FROM_ACCOUNT_INVALID:
    'Transfer funds from must be an active bank, cash or credit card account.',
  TRANSFER_TO_ACCOUNT_INVALID:
    'Transfer funds to must be an active bank, cash or credit card account.',
  TRANSFER_CURRENCY_UNSUPPORTED:
    'Transfers are supported between home-currency accounts only.',
};

const PAY_DOWN_MESSAGES: Partial<Record<TransferError, string>> = {
  TRANSFER_FROM_ACCOUNT_INVALID:
    'The account paid from must be an active bank or cash account.',
  TRANSFER_TO_ACCOUNT_INVALID:
    'Choose an active credit card account to pay down.',
};

export const transferError = (code: TransferError, kind: TransferKind) =>
  new ServiceError(
    code,
    (kind === 'pay_down_credit_card' && PAY_DOWN_MESSAGES[code]) ||
      MESSAGES[code],
  );

const MONEY_ACCOUNT_TYPES: string[] = [
  ACCOUNT_TYPE.BANK,
  ACCOUNT_TYPE.CASH,
  ACCOUNT_TYPE.CREDIT_CARD,
];

export interface TransferAccount {
  id: number;
  active: boolean | number;
  accountType: string;
  currencyCode?: string | null;
}

export interface TransferInput {
  from: TransferAccount | null | undefined;
  to: TransferAccount | null | undefined;
  amount: number | string;
  baseCurrency?: string | null;
  kind: TransferKind;
}

/** Throws the first broken rule; returns nothing when the transfer may post. */
export function validateTransfer(input: TransferInput): void {
  const { from, to, kind } = input;
  const fail = (code: TransferError) => {
    throw transferError(code, kind);
  };
  const payDown = kind === 'pay_down_credit_card';
  const fromTypes = payDown
    ? [ACCOUNT_TYPE.BANK, ACCOUNT_TYPE.CASH]
    : MONEY_ACCOUNT_TYPES;
  const toTypes = payDown ? [ACCOUNT_TYPE.CREDIT_CARD] : MONEY_ACCOUNT_TYPES;

  if (!isFixedAmount(input.amount) || Number(input.amount) <= 0) {
    fail(TransferError.TRANSFER_AMOUNT_INVALID);
  }
  if (!from || !from.active || !fromTypes.includes(from.accountType)) {
    fail(TransferError.TRANSFER_FROM_ACCOUNT_INVALID);
  }
  if (!to || !to.active || !toTypes.includes(to.accountType)) {
    fail(TransferError.TRANSFER_TO_ACCOUNT_INVALID);
  }
  if (from!.id === to!.id) fail(TransferError.TRANSFER_SAME_ACCOUNT);
  const foreign = (a: TransferAccount) =>
    !!a.currencyCode &&
    !!input.baseCurrency &&
    a.currencyCode !== input.baseCurrency;
  if (foreign(from!) || foreign(to!)) {
    fail(TransferError.TRANSFER_CURRENCY_UNSUPPORTED);
  }
}
