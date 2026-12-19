import { getImportDraftNotice } from './importDraftNotice';

describe('getImportDraftNotice', () => {
  it('should warn when the posting column is not mapped', () => {
    const notice = getImportDraftNotice(
      'Bill',
      [{ from: 'A', to: 'billNumber' }],
      3,
    );
    expect(notice?.draftCount).toBe(3);
    expect(notice?.draftNotice).toContain(
      'All 3 bills will be saved as drafts',
    );
  });

  it.each([
    ['Bill', 'open'],
    ['SaleInvoice', 'delivered'],
    ['SaleReceipt', 'closed'],
  ])('should stay silent when %s has %s mapped', (resource, to) => {
    expect(getImportDraftNotice(resource, [{ from: 'S', to }], 3)).toBeNull();
  });

  it('should ignore resources without a draft state and empty imports', () => {
    expect(getImportDraftNotice('Customer', [], 3)).toBeNull();
    expect(getImportDraftNotice('Bill', [], 0)).toBeNull();
  });
});
