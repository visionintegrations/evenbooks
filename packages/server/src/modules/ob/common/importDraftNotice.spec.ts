import { getImportDraftNotice } from './importDraftNotice';

const docs = (...flags: unknown[]) => flags.map((open) => ({ open }));

describe('getImportDraftNotice', () => {
  it('should warn that all documents are drafts when the column is not mapped', () => {
    const notice = getImportDraftNotice(
      'Bill',
      [{ from: 'A', to: 'billNumber' }],
      docs(undefined, undefined, undefined),
    );
    expect(notice?.draftCount).toBe(3);
    expect(notice?.draftNotice).toContain(
      'All 3 bills will be saved as drafts',
    );
    expect(notice?.draftNotice).toContain('map a column to "open"');
  });

  it('should count the documents whose mapped cell is blank or no', () => {
    const notice = getImportDraftNotice(
      'Bill',
      [{ from: 'Open', to: 'open' }],
      docs(true, false, undefined, true),
    );
    expect(notice?.draftCount).toBe(2);
    expect(notice?.draftNotice).toContain('2 of 4 bills will be saved');
    expect(notice?.draftNotice).toContain('blank or no');
  });

  it('should count documents, not the lines of a document', () => {
    // One bill with three lines is one document.
    const notice = getImportDraftNotice(
      'Bill',
      [],
      [{ open: undefined, entries: [1, 2, 3] }],
    );
    expect(notice?.draftCount).toBe(1);
  });

  it.each([
    ['Bill', 'open'],
    ['SaleInvoice', 'delivered'],
    ['SaleReceipt', 'closed'],
  ])('should stay silent when every %s is posted by %s', (resource, to) => {
    expect(
      getImportDraftNotice(resource, [{ from: 'S', to }], [{ [to]: true }]),
    ).toBeNull();
  });

  it('should ignore resources without a draft state and empty imports', () => {
    expect(getImportDraftNotice('Customer', [], docs(false))).toBeNull();
    expect(getImportDraftNotice('Bill', [], [])).toBeNull();
  });
});
