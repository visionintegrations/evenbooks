import {
  isDocumentPosted,
  matchDocumentRoute,
  VOID_DOCUMENTS,
  VOID_DOCUMENTS_BY_TYPE,
} from './VoidDocuments.registry';
import { adjustValidateBulkDelete } from './PostedDocumentGuard.interceptor';

const d = (type: string) => VOID_DOCUMENTS_BY_TYPE.get(type);

describe('void document registry (A1)', () => {
  it('covers every posting document type', () => {
    expect(VOID_DOCUMENTS.map((x) => x.type).sort()).toEqual(
      [
        'Bill',
        'BillPayment',
        'CashflowTransaction',
        'CreditNote',
        'Expense',
        'InventoryAdjustment',
        'Journal',
        'PaymentReceive',
        'RefundCreditNote',
        'RefundVendorCredit',
        'SaleInvoice',
        'SaleReceipt',
        'VendorCredit',
      ].sort(),
    );
  });

  it('detects posted documents', () => {
    expect(isDocumentPosted(d('SaleInvoice'), { deliveredAt: null })).toBe(
      false,
    );
    expect(
      isDocumentPosted(d('SaleInvoice'), { deliveredAt: '2026-01-01' }),
    ).toBe(true);
    expect(isDocumentPosted(d('Expense'), { publishedAt: null })).toBe(false);
    expect(isDocumentPosted(d('PaymentReceive'), {})).toBe(true);
    expect(isDocumentPosted(d('BillPayment'), {})).toBe(true);
  });

  it('blocks voiding invoices with payments, credits or a write-off', () => {
    const dep = d('SaleInvoice').dependants;
    expect(dep({ paymentAmount: '10.000' })).toMatch(/payments/);
    expect(dep({ creditedAmount: 5 })).toMatch(/credit/);
    expect(dep({ writtenoffAt: '2026-01-01' })).toMatch(/written off/);
    expect(dep({ paymentAmount: '0.000', creditedAmount: 0 })).toBeNull();
  });

  it('blocks voiding bills with payments or allocated landed costs', () => {
    const dep = d('Bill').dependants;
    expect(dep({ paymentAmount: 1 })).toMatch(/payments/);
    expect(dep({ allocatedCostAmount: 1 })).toMatch(/landed/i);
    expect(dep({})).toBeNull();
  });

  it('still voids a bill whose landed-cost line is not allocated yet', () => {
    expect(
      d('Bill').dependants({ landedCostAmount: 50, allocatedCostAmount: 0 }),
    ).toBeNull();
  });

  it('declares landed cost allocated TO a bill as a blocking dependant row', () => {
    expect(d('Bill').dependantRows).toEqual([
      expect.objectContaining({
        table: 'billLocatedCosts',
        foreignKey: 'billId',
      }),
    ]);
  });

  it('blocks voiding bank transactions created from the bank feed', () => {
    expect(
      d('CashflowTransaction').dependants({ uncategorizedTransactionId: 4 }),
    ).toMatch(/Uncategorize/);
  });

  it('payments unapply from invoices and bills', () => {
    expect(d('PaymentReceive').unapplyLines).toMatchObject({
      targetTable: 'salesInvoices',
      targetColumn: 'paymentAmount',
    });
    expect(d('BillPayment').unapplyLines).toMatchObject({
      targetTable: 'bills',
      targetColumn: 'paymentAmount',
    });
    expect(d('RefundCreditNote').unapplyParent).toMatchObject({
      targetTable: 'creditNotes',
      targetColumn: 'refundedAmount',
    });
  });

  it('P4b: a credit note or refund owned by a live refund receipt is not voided on its own', () => {
    expect(d('CreditNote').dependantRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: 'obRefundReceipts',
          foreignKey: 'creditNoteId',
          where: { voidedAt: null },
        }),
      ]),
    );
    expect(d('RefundCreditNote').dependantRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: 'obRefundReceipts',
          foreignKey: 'refundCreditNoteId',
          where: { voidedAt: null },
        }),
      ]),
    );
  });
});

describe('matchDocumentRoute (A1)', () => {
  it('matches deletes, bulk deletes and writes', () => {
    expect(
      matchDocumentRoute('DELETE', '/api/sale-invoices/:id'),
    ).toMatchObject({
      kind: 'delete',
      paramName: 'id',
      descriptor: { type: 'SaleInvoice' },
    });
    expect(matchDocumentRoute('POST', '/api/bills/bulk-delete')).toMatchObject({
      kind: 'bulk-delete',
      descriptor: { type: 'Bill' },
    });
    expect(
      matchDocumentRoute('POST', '/api/expenses/validate-bulk-delete'),
    ).toMatchObject({ kind: 'validate-bulk-delete' });
    expect(matchDocumentRoute('PUT', '/api/sale-invoices/:id')).toMatchObject({
      kind: 'mutate',
    });
    expect(
      matchDocumentRoute('POST', '/api/sale-invoices/:id/writeoff'),
    ).toMatchObject({ kind: 'mutate' });
    expect(
      matchDocumentRoute('DELETE', '/api/bill-payments/:billPaymentId'),
    ).toMatchObject({ kind: 'delete', paramName: 'billPaymentId' });
  });

  it('prefers refunds over their parent route', () => {
    expect(
      matchDocumentRoute('DELETE', '/api/credit-notes/refunds/:refundCreditId'),
    ).toMatchObject({
      kind: 'delete',
      descriptor: { type: 'RefundCreditNote' },
    });
    expect(
      matchDocumentRoute('POST', '/api/credit-notes/:creditNoteId/refunds'),
    ).toMatchObject({ kind: 'mutate', descriptor: { type: 'CreditNote' } });
  });

  it('ignores reads, mail, the void route itself and unrelated routes', () => {
    expect(matchDocumentRoute('GET', '/api/sale-invoices/:id')).toBeNull();
    expect(
      matchDocumentRoute('POST', '/api/sale-invoices/:id/mail'),
    ).toBeNull();
    expect(
      matchDocumentRoute('POST', '/api/sale-invoices/:id/void'),
    ).toBeNull();
    expect(matchDocumentRoute('POST', '/api/sale-invoices')).toBeNull();
    expect(
      matchDocumentRoute('DELETE', '/api/credit-notes/applied-invoices/:id'),
    ).toBeNull();
    expect(matchDocumentRoute('DELETE', '/api/customers/:id')).toBeNull();
  });
});

describe('adjustValidateBulkDelete (A1)', () => {
  it('moves posted ids to the non-deletable side', () => {
    expect(
      adjustValidateBulkDelete(
        {
          deletableIds: [1, 2, 3],
          nonDeletableIds: [4],
          deletableCount: 3,
          nonDeletableCount: 1,
        },
        [2, 3],
      ),
    ).toEqual({
      deletableIds: [1],
      nonDeletableIds: [4, 2, 3],
      deletableCount: 1,
      nonDeletableCount: 3,
    });
    expect(
      adjustValidateBulkDelete({ deletable_ids: [5], non_deletable_ids: [] }, [
        5,
      ]),
    ).toMatchObject({ deletable_count: 0, non_deletable_count: 1 });
  });
});
