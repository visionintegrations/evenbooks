/**
 * Evenbooks M8 P9b (G22): rules a bad-debt write-off must pass before the engine posts it.
 * The engine only checks the written-off state and the transactions lock / closing date.
 */
import * as moment from 'moment';
import { AccountTypesUtils } from '@/libs/accounts-utils/AccountTypesUtils';
import { ACCOUNT_ROOT_TYPE } from '@/constants/accounts';

export const WRITEOFF_ERRORS = {
  NOT_DELIVERED: 'WRITEOFF_INVOICE_NOT_DELIVERED',
  NO_OPEN_BALANCE: 'WRITEOFF_NO_OPEN_BALANCE',
  DATE_BEFORE_INVOICE: 'WRITEOFF_DATE_BEFORE_INVOICE',
  ACCOUNT_NOT_FOUND: 'WRITEOFF_ACCOUNT_NOT_FOUND',
  ACCOUNT_INACTIVE: 'WRITEOFF_ACCOUNT_INACTIVE',
  ACCOUNT_NOT_EXPENSE: 'WRITEOFF_ACCOUNT_NOT_EXPENSE',
  EDIT_REFUSED: 'WRITEOFF_INVOICE_EDIT_REFUSED',
} as const;

export const WRITEOFF_MESSAGES: Record<string, string> = {
  [WRITEOFF_ERRORS.NOT_DELIVERED]:
    'Only a sent (posted) invoice can be written off.',
  [WRITEOFF_ERRORS.NO_OPEN_BALANCE]:
    'The invoice has no open balance to write off.',
  [WRITEOFF_ERRORS.DATE_BEFORE_INVOICE]:
    'The write-off date cannot be before the invoice date.',
  [WRITEOFF_ERRORS.ACCOUNT_NOT_FOUND]: 'The expense account was not found.',
  [WRITEOFF_ERRORS.ACCOUNT_INACTIVE]: 'The expense account is inactive.',
  [WRITEOFF_ERRORS.ACCOUNT_NOT_EXPENSE]:
    'Choose an expense account for the write-off.',
  [WRITEOFF_ERRORS.EDIT_REFUSED]:
    'This invoice was written off as bad debt. Cancel the write-off first, then edit the invoice.',
};

export interface WriteoffInvoiceFacts {
  invoiceDate: unknown;
  isDelivered: boolean;
  dueAmount: number;
}

export interface WriteoffAccountFacts {
  accountType: string;
  active: boolean | number;
}

/** Returns the error type that refuses the write-off, or null when it may go ahead. */
export function writeoffRefusal(
  invoice: WriteoffInvoiceFacts,
  writeoffDate: string,
  account: WriteoffAccountFacts | undefined | null,
): string | null {
  if (!invoice.isDelivered) return WRITEOFF_ERRORS.NOT_DELIVERED;
  if (!(Math.round(Number(invoice.dueAmount) * 100) > 0)) {
    return WRITEOFF_ERRORS.NO_OPEN_BALANCE;
  }
  const invoiceDay = moment(invoice.invoiceDate as any).format('YYYY-MM-DD');
  if (moment(writeoffDate).format('YYYY-MM-DD') < invoiceDay) {
    return WRITEOFF_ERRORS.DATE_BEFORE_INVOICE;
  }
  if (!account) return WRITEOFF_ERRORS.ACCOUNT_NOT_FOUND;
  if (!account.active) return WRITEOFF_ERRORS.ACCOUNT_INACTIVE;
  if (
    !AccountTypesUtils.isRootTypeEqualsKey(
      account.accountType,
      ACCOUNT_ROOT_TYPE.EXPENSE,
    )
  ) {
    return WRITEOFF_ERRORS.ACCOUNT_NOT_EXPENSE;
  }
  return null;
}

/**
 * Returns the error type that refuses an edit of the invoice, or null. A written-off invoice
 * can't be edited: the write-off amount and its GL entry were fixed from the open balance at
 * the time, so a new total would leave them stale. Cancel the write-off first.
 */
export function invoiceEditRefusal(
  invoice: { writtenoffAt?: unknown } | null | undefined,
): string | null {
  return invoice?.writtenoffAt ? WRITEOFF_ERRORS.EDIT_REFUSED : null;
}
