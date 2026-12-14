import { assignRowContacts } from './lineContacts';

const row = (
  referenceType: string,
  referenceId: number,
  contactId: number | null,
) => ({
  referenceType,
  referenceId,
  contactId,
  contactName: null as string | null,
  contactKind: null as 'customer' | 'vendor' | null,
});

describe('C3 line contacts', () => {
  const contacts = new Map([
    [1, { name: 'Customer A', kind: 'customer' as const }],
    [2, { name: 'Vendor B', kind: 'vendor' as const }],
    [3, { name: 'Customer C', kind: 'customer' as const }],
  ]);

  it("keeps a line's own contact ahead of the transaction's contact", () => {
    // Journal entry: A/R line for customer A (id 1) and A/P line for vendor B (id 2).
    // The transaction's contact is the min id (1); the A/P line must stay on B.
    const rows = [
      row('ManualJournal', 7, 1),
      row('ManualJournal', 7, 2),
      row('ManualJournal', 7, null),
    ];
    assignRowContacts(
      rows,
      new Map([['ManualJournal:7', 1]]),
      contacts,
      (t, id) => `${t}:${id}`,
    );
    expect(rows.map((r) => r.contactName)).toEqual([
      'Customer A',
      'Vendor B',
      'Customer A',
    ]);
    expect(rows[1].contactKind).toBe('vendor');
  });

  it('splits a deposit per customer and leaves its bank and cash-back lines without a contact', () => {
    const rows = [
      row('BankDeposit', 9, 1),
      row('BankDeposit', 9, 3),
      row('BankDeposit', 9, null),
    ];
    assignRowContacts(
      rows,
      new Map([['BankDeposit:9', 1]]),
      contacts,
      (t, id) => `${t}:${id}`,
    );
    expect(rows.map((r) => r.contactId)).toEqual([1, 3, null]);
    expect(rows[2].contactName).toBeNull();
  });

  it('falls back to the transaction contact, and clears unknown contacts', () => {
    const rows = [row('SaleInvoice', 1, null), row('SaleInvoice', 2, 99)];
    assignRowContacts(
      rows,
      new Map([['SaleInvoice:1', 3]]),
      contacts,
      (t, id) => `${t}:${id}`,
    );
    expect(rows[0]).toMatchObject({
      contactId: 3,
      contactName: 'Customer C',
      contactKind: 'customer',
    });
    expect(rows[1]).toMatchObject({
      contactId: null,
      contactName: null,
      contactKind: null,
    });
  });
});
