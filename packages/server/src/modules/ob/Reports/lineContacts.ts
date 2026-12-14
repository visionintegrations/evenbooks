import { ContactKind } from './report.types';

interface ContactRow {
  referenceType: string;
  referenceId: number;
  contactId: number | null;
  contactName: string | null;
  contactKind: ContactKind | null;
}

/**
 * Transactions whose contact-less lines stay without a contact: a bank deposit's bank
 * debit and cash-back lines belong to no customer (its Undeposited Funds lines carry
 * their own received-from contact).
 */
const NO_CONTACT_FALLBACK = new Set(['BankDeposit']);

/**
 * Sets each row's contact: the line's own contact first (an A/P line for vendor B
 * stays on B even when the entry also has a customer line), else the transaction's
 * contact (invoice income lines carry none). Unknown contact ids are cleared.
 */
export const assignRowContacts = (
  rows: ContactRow[],
  contactByTxn: Map<string, number>,
  contacts: Map<number, { name: string; kind: ContactKind | null }>,
  keyOf: (referenceType: string, referenceId: number) => string,
): void => {
  rows.forEach((r) => {
    const fallback = NO_CONTACT_FALLBACK.has(r.referenceType)
      ? undefined
      : contactByTxn.get(keyOf(r.referenceType, r.referenceId));
    const id = r.contactId ?? fallback ?? null;
    const c = id ? contacts.get(id) : undefined;
    r.contactId = c ? id : null;
    r.contactName = c?.name ?? null;
    r.contactKind = c?.kind ?? null;
  });
};
