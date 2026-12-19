import { buildPayeeByReference, payeeContactIds } from './reconciliationPayee';

const names = new Map([
  [1, 'Harbor Light Bakery'],
  [2, 'Granite Peak Paper'],
]);

describe('reconciliation payee', () => {
  it('names the contact of a single-contact document', () => {
    const lines = [
      { referenceType: 'PaymentReceive', referenceId: 5, contactId: 1 },
    ];
    expect(buildPayeeByReference(lines, names).get('PaymentReceive:5')).toBe(
      'Harbor Light Bakery',
    );
  });

  it('returns null for lines without a contact (transfers, journals)', () => {
    const lines = [
      { referenceType: 'ManualJournal', referenceId: 9, contactId: null },
    ];
    expect(
      buildPayeeByReference(lines, names).get('ManualJournal:9') ?? null,
    ).toBeNull();
  });

  it('returns null when one document spans several contacts', () => {
    const lines = [
      { referenceType: 'Deposit', referenceId: 3, contactId: 1 },
      { referenceType: 'Deposit', referenceId: 3, contactId: 2 },
    ];
    expect(buildPayeeByReference(lines, names).get('Deposit:3')).toBeNull();
  });

  it('lists each contact id once for a single batched lookup', () => {
    const lines = [
      { referenceType: 'A', referenceId: 1, contactId: 2 },
      { referenceType: 'A', referenceId: 2, contactId: 2 },
      { referenceType: 'B', referenceId: 1, contactId: null },
    ];
    expect(payeeContactIds(lines)).toEqual([2]);
  });
});

describe('reconciliation payee from the source document', () => {
  const bankLine = {
    referenceType: 'PaymentReceive',
    referenceId: 5,
    contactId: null,
  };

  it('uses the document contact when the bank-side line has none', () => {
    const docs = new Map([['PaymentReceive:5', new Set([1])]]);
    expect(
      buildPayeeByReference([bankLine], names, docs).get('PaymentReceive:5'),
    ).toBe('Harbor Light Bakery');
    expect(payeeContactIds([bankLine], docs)).toEqual([1]);
  });

  it('returns null when the document names several contacts, even if a line has one', () => {
    const docs = new Map([['PaymentReceive:5', new Set([1, 2])]]);
    const lines = [{ ...bankLine, contactId: 1 }];
    expect(
      buildPayeeByReference(lines, names, docs).get('PaymentReceive:5'),
    ).toBeNull();
  });
});
