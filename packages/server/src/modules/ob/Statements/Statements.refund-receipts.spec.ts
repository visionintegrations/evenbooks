import { buildActivity, refundReceiptOwners } from './Statements.utils';

/**
 * Evenbooks P4 (D2, landed with P4c): a live refund receipt's credit memo and refund show as
 * one "Refund receipt" line on a statement; other credit memos and refunds are unchanged.
 */
const row = (
  date: string,
  referenceType: string,
  referenceId: number,
  debit: number,
  credit: number,
  id: number,
) => ({
  id,
  date,
  referenceType,
  referenceId,
  debit,
  credit,
  transactionNumber: `N${referenceId}`,
});

const owners = refundReceiptOwners([
  { id: 7, creditNoteId: 11, refundCreditNoteId: 21, number: 'CN-11' },
]);

describe('statement activity with refund receipts (P4 D2)', () => {
  it('maps both halves of a refund receipt to the receipt', () => {
    expect(owners.get('CreditNote:11')).toEqual({
      referenceType: 'RefundReceipt',
      referenceId: 7,
      number: 'CN-11',
    });
    expect(owners.get('RefundCreditNote:21')?.referenceId).toBe(7);
    expect(owners.get('CreditNote:12')).toBeUndefined();
  });

  it('shows one Refund receipt line with its gross charge and credit, netting to zero', () => {
    const a = buildActivity(
      [
        row('2026-12-01', 'SaleInvoice', 1, 200, 0, 1),
        row('2026-12-05', 'CreditNote', 11, 0, 108, 2),
        row('2026-12-05', 'RefundCreditNote', 21, 108, 0, 3),
      ],
      '2026-12-01',
      owners,
    );
    expect(a.lines.map((l) => l.type)).toEqual(['Invoice', 'Refund receipt']);
    const rr = a.lines[1];
    expect(rr).toMatchObject({
      referenceType: 'RefundReceipt',
      referenceId: 7,
      number: 'CN-11',
      amount: 0,
      charge: 108,
      credit: 108,
      balance: 200,
    });
    expect(a.endingBalance).toBe(200);
    // Totals stay consistent: opening + charges - credits = ending.
    expect(a.openingBalance + a.totalCharges - a.totalCredits).toBe(
      a.endingBalance,
    );
  });

  it('leaves credit memos and refunds that no refund receipt owns as they were', () => {
    const a = buildActivity(
      [
        row('2026-12-05', 'CreditNote', 12, 0, 50, 1),
        row('2026-12-06', 'RefundCreditNote', 22, 20, 0, 2),
      ],
      '2026-12-01',
      owners,
    );
    expect(a.lines.map((l) => [l.type, l.charge, l.credit])).toEqual([
      ['Credit memo', 0, 50],
      ['Refund', 20, 0],
    ]);
    expect(a.endingBalance).toBe(-30);
  });

  it('drops a voided refund receipt (not an owner) whose halves net to zero', () => {
    const a = buildActivity(
      [
        row('2026-12-05', 'CreditNote', 11, 0, 108, 1),
        row('2026-12-05', 'CreditNote', 11, 108, 0, 2),
        row('2026-12-05', 'RefundCreditNote', 21, 108, 0, 3),
        row('2026-12-05', 'RefundCreditNote', 21, 0, 108, 4),
      ],
      '2026-12-01',
    );
    expect(a.lines).toEqual([]);
  });

  it('puts a refund receipt dated before the start in the opening balance only', () => {
    const a = buildActivity(
      [
        row('2026-11-05', 'CreditNote', 11, 0, 108, 1),
        row('2026-11-05', 'RefundCreditNote', 21, 108, 0, 2),
      ],
      '2026-12-01',
      owners,
    );
    expect(a.lines).toEqual([]);
    expect(a.openingBalance).toBe(0);
  });
});
