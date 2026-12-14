import {
  latestByDoc,
  parseDocIds,
  recipientList,
  SALES_MAIL_ERRORS,
  sentDocId,
} from './SalesMail.rules';

describe('SalesMail rules', () => {
  it('normalises, de-duplicates and validates recipients', () => {
    expect(
      recipientList([' A@Example.com ', 'a@example.com', 'b@example.org']),
    ).toEqual(['a@example.com', 'b@example.org']);
    expect(recipientList(undefined)).toEqual([]);
  });

  it('rejects an invalid address', () => {
    expect(() => recipientList(['not an email'])).toThrow(
      expect.objectContaining({
        errorType: SALES_MAIL_ERRORS.MAIL_RECIPIENT_INVALID,
      }),
    );
  });

  it('caps a field at 50 addresses', () => {
    const many = Array.from({ length: 51 }, (_, i) => `u${i}@example.com`);
    expect(() => recipientList(many)).toThrow(
      expect.objectContaining({
        errorType: SALES_MAIL_ERRORS.MAIL_RECIPIENT_INVALID,
      }),
    );
  });

  it('reads the document id from each engine mail-sent payload', () => {
    expect(sentDocId('invoice', { saleInvoiceId: 4 })).toBe(4);
    expect(sentDocId('estimate', { saleEstimateId: 5 })).toBe(5);
    expect(sentDocId('receipt', { saleReceiptId: 6 })).toBe(6);
    expect(sentDocId('payment', { paymentReceiveId: 7 })).toBe(7);
    expect(sentDocId('credit_note', { creditNoteId: 8 })).toBe(8);
    expect(sentDocId('invoice', {})).toBeNull();
  });

  it('parses a comma list of ids, dropping junk and capping at 500', () => {
    expect(parseDocIds('1, 2,x,2,-3')).toEqual([1, 2]);
    expect(parseDocIds(undefined)).toEqual([]);
    expect(
      parseDocIds(Array.from({ length: 600 }, (_, i) => i + 1).join(',')),
    ).toHaveLength(500);
  });

  it('keeps the latest send per document', () => {
    const rows = [
      { docId: 1, sentTo: 'a@x.io', sentAt: '2026-12-01 10:00:00' },
      { docId: 1, sentTo: 'b@x.io', sentAt: '2026-12-02 10:00:00' },
      { docId: 2, sentTo: 'c@x.io', sentAt: '2026-12-01 09:00:00' },
    ];
    expect(latestByDoc(rows)).toEqual([
      { docId: 1, sentTo: 'b@x.io', sentAt: '2026-12-02 10:00:00', count: 2 },
      { docId: 2, sentTo: 'c@x.io', sentAt: '2026-12-01 09:00:00', count: 1 },
    ]);
  });
});
