import {
  hiddenVoidedRefs,
  matchDocumentLabel,
  refOf,
  untickReference,
} from './reconcile.utils';

const row = (
  referenceType: string,
  referenceId: number,
  index: number,
  debit: number,
  credit: number,
) => ({ referenceType, referenceId, index, debit, credit });

describe('C1 reconcile report: voided items', () => {
  const rows = [
    row('BankFeedPosting', 1, 1, 0, 40), // voided original
    row('BankFeedPosting', 1, 1001, 40, 0), // its reversal
    row('BankFeedPosting', 2, 1, 0, 25), // live posting
    row('BankDeposit', 9, 1, 300, 0), // voided deposit
    row('BankDeposit', 9, 1001, 0, 300),
  ];
  const voided = new Set(['BankFeedPosting:1', 'BankDeposit:9']);

  it('hides the original and the reversal of voided documents', () => {
    const hidden = hiddenVoidedRefs(rows, voided, () => false);
    expect([...hidden].sort()).toEqual(['BankDeposit:9', 'BankFeedPosting:1']);
    const shown = rows.filter((r) => !hidden.has(refOf(r)));
    expect(shown).toEqual([rows[2]]);
  });

  it('removes a net-zero amount, so the uncleared total still ties out', () => {
    const hidden = hiddenVoidedRefs(rows, voided, () => false);
    const net = (list: typeof rows) =>
      list.reduce((a, r) => a + r.debit - r.credit, 0);
    expect(net(rows.filter((r) => hidden.has(refOf(r))))).toBe(0);
    expect(net(rows.filter((r) => !hidden.has(refOf(r))))).toBe(net(rows));
  });

  it('keeps both rows when either one is cleared or reconciled', () => {
    const hidden = hiddenVoidedRefs(
      rows,
      voided,
      (r) => r.referenceType === 'BankDeposit' && r.index === 1001,
    );
    expect([...hidden]).toEqual(['BankFeedPosting:1']);
  });
});

describe('C1 undo: untick a posting from an in-progress reconcile draft', () => {
  it('removes every tick of the posting and keeps the others', () => {
    const draft = [
      { referenceType: 'BankFeedPosting', referenceId: 5, index: 1 },
      { referenceType: 'BankFeedPosting', referenceId: 5, index: 2 },
      { referenceType: 'BankFeedPosting', referenceId: 6, index: 1 },
      { referenceType: 'Expense', referenceId: 5, index: 1 },
    ];
    const { kept, removed } = untickReference(draft, 'BankFeedPosting', 5);
    expect(kept).toEqual([draft[2], draft[3]]);
    expect(removed).toEqual([draft[0], draft[1]]);
  });

  it('matches ids sent as strings', () => {
    const { removed } = untickReference(
      [{ referenceType: 'BankFeedPosting', referenceId: '5' as any, index: 1 }],
      'BankFeedPosting',
      5,
    );
    expect(removed).toHaveLength(1);
  });

  it('handles an empty draft', () => {
    expect(untickReference(null, 'BankFeedPosting', 5)).toEqual({
      kept: [],
      removed: [],
    });
  });
});

describe('C1 match label', () => {
  it('names the document in QuickBooks words', () => {
    expect(matchDocumentLabel('SaleInvoice', 'INV-2001')).toBe(
      'Invoice INV-2001',
    );
    expect(matchDocumentLabel('ManualJournal', null)).toBe('Journal entry');
    expect(matchDocumentLabel('SomeNewType', '7')).toBe('Some New Type 7');
  });
});
