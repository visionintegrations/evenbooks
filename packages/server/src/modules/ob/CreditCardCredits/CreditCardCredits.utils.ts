/**
 * Evenbooks M8 P2: pure rules for credit card credits (a refund onto a credit card).
 * Amounts are whole cents in the API and integer milli-units in the maths (the GL scale,
 * DECIMAL(13,3)), never floats. See docs/evenbooks/design/m8-p2-money-movement.md, section 2.4.
 */
import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import type { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import {
  fromMilli,
  isBalanced,
  toMilli,
} from '@/modules/ob/BankDeposits/BankDeposits.utils';

export const CREDIT_CARD_CREDIT_REFERENCE = 'CreditCardCredit';

export enum CreditCardCreditError {
  CARD_CREDIT_NOT_FOUND = 'CARD_CREDIT_NOT_FOUND',
  CARD_CREDIT_ALREADY_VOIDED = 'CARD_CREDIT_ALREADY_VOIDED',
  CARD_CREDIT_EMPTY = 'CARD_CREDIT_EMPTY',
  CARD_CREDIT_TOTAL_NOT_POSITIVE = 'CARD_CREDIT_TOTAL_NOT_POSITIVE',
  CARD_CREDIT_ACCOUNT_INVALID = 'CARD_CREDIT_ACCOUNT_INVALID',
  CARD_CREDIT_CURRENCY_UNSUPPORTED = 'CARD_CREDIT_CURRENCY_UNSUPPORTED',
  CARD_CREDIT_LINE_ACCOUNT_INVALID = 'CARD_CREDIT_LINE_ACCOUNT_INVALID',
  CARD_CREDIT_LINE_AMOUNT_INVALID = 'CARD_CREDIT_LINE_AMOUNT_INVALID',
  CARD_CREDIT_PAYEE_INVALID = 'CARD_CREDIT_PAYEE_INVALID',
  CARD_CREDIT_LEDGER_UNBALANCED = 'CARD_CREDIT_LEDGER_UNBALANCED',
  CARD_CREDIT_LEDGER_ROWS_MISSING = 'CARD_CREDIT_LEDGER_ROWS_MISSING',
  CARD_CREDIT_RECONCILED = 'CARD_CREDIT_RECONCILED',
  CARD_CREDIT_MATCHED = 'CARD_CREDIT_MATCHED',
}

const MESSAGES: Record<CreditCardCreditError, string> = {
  CARD_CREDIT_NOT_FOUND: 'The credit card credit was not found.',
  CARD_CREDIT_ALREADY_VOIDED: 'The credit card credit is already voided.',
  CARD_CREDIT_EMPTY: 'Add at least one category line to the credit.',
  CARD_CREDIT_TOTAL_NOT_POSITIVE: 'The credit total must be more than zero.',
  CARD_CREDIT_ACCOUNT_INVALID: 'Choose an active credit card account.',
  CARD_CREDIT_CURRENCY_UNSUPPORTED:
    'Credit card credits are supported in the home currency only.',
  CARD_CREDIT_LINE_ACCOUNT_INVALID:
    'A category must be an active account other than the credit card, A/R or A/P.',
  CARD_CREDIT_LINE_AMOUNT_INVALID:
    'A line amount must be non-zero with at most two decimals.',
  CARD_CREDIT_PAYEE_INVALID: 'The payee must be an existing vendor.',
  CARD_CREDIT_LEDGER_UNBALANCED:
    'The credit card credit journal does not balance.',
  CARD_CREDIT_LEDGER_ROWS_MISSING:
    'The ledger entries of this credit were not found, so it cannot be voided.',
  CARD_CREDIT_RECONCILED:
    'The credit card credit belongs to a completed reconciliation. Undo the reconciliation first.',
  CARD_CREDIT_MATCHED:
    'The credit card credit is matched to a bank transaction. Unmatch it first.',
};

/** Refusals of the shared bank checks (`assertLedgerRowsUnlocked`). */
export const CARD_CREDIT_GUARD_CODES = {
  reconciled: {
    code: CreditCardCreditError.CARD_CREDIT_RECONCILED,
    message: MESSAGES.CARD_CREDIT_RECONCILED,
  },
  matched: {
    code: CreditCardCreditError.CARD_CREDIT_MATCHED,
    message: MESSAGES.CARD_CREDIT_MATCHED,
  },
};

export const cardCreditError = (code: CreditCardCreditError, payload?: any) =>
  new ServiceError(
    code,
    MESSAGES[code],
    payload,
    code === CreditCardCreditError.CARD_CREDIT_NOT_FOUND
      ? HttpStatus.NOT_FOUND
      : HttpStatus.BAD_REQUEST,
  );

/** A finite amount with at most two decimals (whole cents). */
export function isFixedAmount(v: unknown): boolean {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') {
    return false;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return false;
  // In milli-units (the GL scale) a whole-cent amount is an integer multiple of 10.
  const milli = n * 1000;
  const rounded = Math.round(milli);
  return Math.abs(milli - rounded) < 1e-6 && rounded % 10 === 0;
}

/** Total = sum of the lines. Every line is non-zero whole cents; the total must be > 0. */
export function computeCreditTotal(
  lines: Array<{ amount: number | string }>,
): number {
  if (!lines.length)
    throw cardCreditError(CreditCardCreditError.CARD_CREDIT_EMPTY);
  if (lines.some((l) => !isFixedAmount(l.amount) || toMilli(l.amount) === 0)) {
    throw cardCreditError(
      CreditCardCreditError.CARD_CREDIT_LINE_AMOUNT_INVALID,
    );
  }
  const total = lines.reduce((a, l) => a + toMilli(l.amount), 0);
  if (total <= 0) {
    throw cardCreditError(CreditCardCreditError.CARD_CREDIT_TOTAL_NOT_POSITIVE);
  }
  return fromMilli(total);
}

export interface CardCreditHeader {
  id: number;
  cardAccountId: number;
  payeeId?: number | null;
  creditDate: any;
  referenceNo?: string | null;
  currencyCode: string;
  total: number | string;
  userId?: number | null;
  branchId?: number | null;
}

export interface CardCreditLineRow {
  index: number;
  accountId: number;
  amount: number | string;
  description?: string | null;
}

/**
 * The card credit journal: Dr credit card (total), Cr each line account (a negative line
 * posts as a debit). Every row carries the payee as contact. General basis rows.
 */
export function buildCreditCardCreditEntries(
  credit: CardCreditHeader,
  lines: CardCreditLineRow[],
  accountNormals: Record<number, string>,
): ILedgerEntry[] {
  const common = {
    currencyCode: credit.currencyCode,
    exchangeRate: 1,
    date: credit.creditDate,
    transactionType: CREDIT_CARD_CREDIT_REFERENCE,
    transactionId: credit.id,
    transactionNumber: credit.referenceNo || undefined,
    referenceNumber: credit.referenceNo || undefined,
    userId: credit.userId ?? undefined,
    branchId: credit.branchId ?? undefined,
    contactId: credit.payeeId ?? undefined,
  };
  const normal = (id: number) => accountNormals[id] || 'debit';
  const entries: ILedgerEntry[] = [
    {
      ...common,
      debit: fromMilli(toMilli(credit.total)),
      credit: 0,
      accountId: credit.cardAccountId,
      accountNormal: normal(credit.cardAccountId),
      index: 1,
    } as ILedgerEntry,
  ];
  lines.forEach((line, i) => {
    const m = toMilli(line.amount);
    if (m === 0) return;
    entries.push({
      ...common,
      debit: m < 0 ? fromMilli(-m) : 0,
      credit: m > 0 ? fromMilli(m) : 0,
      accountId: line.accountId,
      accountNormal: normal(line.accountId),
      note: line.description || undefined,
      index: i + 2,
    } as ILedgerEntry);
  });
  if (!isBalanced(entries)) {
    throw cardCreditError(CreditCardCreditError.CARD_CREDIT_LEDGER_UNBALANCED);
  }
  return entries;
}
