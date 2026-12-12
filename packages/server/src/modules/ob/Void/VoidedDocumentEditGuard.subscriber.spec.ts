import { VoidedDocumentEditGuardSubscriber } from './VoidedDocumentEditGuard.subscriber';

/** Fake knex trx recording the FOR UPDATE lock and answering the void lookup. */
function fakeTrx(voided: Array<{ documentType: string; documentId: number }>) {
  const calls: string[] = [];
  const trx: any = (table: string) => ({
    where: (cond: any, val?: any) => ({
      forUpdate: () => ({
        first: async () => {
          calls.push(`lock:${table}:${val}`);
          return { id: val };
        },
      }),
      first: async () => {
        calls.push(`read:${table}`);
        return voided.find(
          (v) =>
            v.documentType === cond.documentType &&
            v.documentId === cond.documentId,
        )
          ? { id: 1 }
          : undefined;
      },
    }),
  });
  return { trx, calls };
}

describe('VoidedDocumentEditGuardSubscriber (A1)', () => {
  const sub = new VoidedDocumentEditGuardSubscriber(() => {
    throw new Error('must use the event trx');
  });

  it('rejects editing a voided invoice inside the edit transaction, after locking the row', async () => {
    const { trx, calls } = fakeTrx([
      { documentType: 'SaleInvoice', documentId: 9 },
    ]);
    await expect(
      sub.onSaleInvoiceEditing({ oldSaleInvoice: { id: 9 }, trx } as any),
    ).rejects.toMatchObject({ errorType: 'DOCUMENT_VOIDED' });
    expect(calls).toEqual(['lock:salesInvoices:9', 'read:obDocumentVoids']);
  });

  it('lets edits of documents that are not voided through', async () => {
    const { trx } = fakeTrx([{ documentType: 'SaleInvoice', documentId: 9 }]);
    await expect(
      sub.onBillEditing({ oldBill: { id: 9 }, trx } as any),
    ).resolves.toBeUndefined();
    await expect(
      sub.onExpenseEditing({ oldExpense: { id: 3 }, trx } as any),
    ).resolves.toBeUndefined();
  });

  it('covers every editable document type', () => {
    const handlers = Object.getOwnPropertyNames(
      VoidedDocumentEditGuardSubscriber.prototype,
    ).filter((n) => n.endsWith('Editing'));
    expect(handlers.sort()).toEqual(
      [
        'onBillEditing',
        'onBillPaymentEditing',
        'onCreditNoteEditing',
        'onExpenseEditing',
        'onInventoryAdjustmentEditing',
        'onManualJournalEditing',
        'onPaymentReceiveEditing',
        'onSaleInvoiceEditing',
        'onSaleReceiptEditing',
        'onVendorCreditEditing',
      ].sort(),
    );
  });
});
