import * as moment from 'moment';
import { AccountTransaction } from '../Accounts/models/AccountTransaction.model';
import { ILedgerEntry } from './types/Ledger.types';

/** The accounts_transactions `note` column is varchar(255). */
const MAX_NOTE_LENGTH = 255;

/**
 * Evenbooks: a line description may be longer than the ledger's note column. The document keeps the whole
 * text; its ledger copy is shortened, so saving no longer fails. Cut by code point, as MySQL counts.
 */
export const ledgerNote = (note?: string): string | undefined => {
  if (!note || note.length <= MAX_NOTE_LENGTH) return note;
  const chars = Array.from(note);
  return chars.length <= MAX_NOTE_LENGTH
    ? note
    : `${chars.slice(0, MAX_NOTE_LENGTH - 1).join('')}…`;
};

export const transformLedgerEntryToTransaction = (
  entry: ILedgerEntry,
): Partial<AccountTransaction> => {
  return {
    date: moment(entry.date).toDate(),

    credit: entry.credit,
    debit: entry.debit,

    currencyCode: entry.currencyCode,
    exchangeRate: entry.exchangeRate,

    accountId: entry.accountId,
    contactId: entry.contactId,

    referenceType: entry.transactionType,
    referenceId: entry.transactionId,

    transactionNumber: entry.transactionNumber,
    transactionType: entry.transactionSubType,

    referenceNumber: entry.referenceNumber,

    note: ledgerNote(entry.note),

    index: entry.index,
    indexGroup: entry.indexGroup,

    branchId: entry.branchId,
    userId: entry.userId,
    itemId: entry.itemId,
    projectId: entry.projectId,

    costable: entry.costable,

    taxRateId: entry.taxRateId,
    taxRate: entry.taxRate,

    basis: entry.basis ?? null,
  };
};
