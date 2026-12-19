import { TaxHit, findFiledPeriod } from './SalesTaxPeriodLock';
import { SalesTaxPeriodLockSubscriber } from './SalesTaxPeriodLock.subscriber';

/**
 * Evenbooks P4a: the C2 tax return lock also guards sales receipts (tax in both bases on the
 * receipt date), credit memos (accrual on the credit date) and credit-memo refunds (cash on
 * the refund date): create, edit, close/open, delete, void and refunds.
 */
describe('C2 tax return lock: sales receipts and credit memos (P4a)', () => {
  const POSTED: TaxHit[] = [{ taxRateId: 10, date: '2026-02-15', basis: null }];
  const setup = (rates: number[] = [10]) => {
    const calls: TaxHit[][] = [];
    const lock: any = {
      assertOpen: jest.fn(async (hits: TaxHit[]) => {
        calls.push(hits);
      }),
      postedHits: jest.fn(async (_type: string, ids: number[]) =>
        ids.length ? POSTED : [],
      ),
      invoicePostedHits: jest.fn(async () => []),
      entryRateIds: jest.fn(async () => rates),
      creditNoteRefunds: jest.fn(async () => [] as any[]),
    };
    return { sub: new SalesTaxPeriodLockSubscriber(lock), lock, calls };
  };
  const trx: any = {};

  describe('sales receipts', () => {
    it('checks a closed new receipt on its date in both bases', async () => {
      const { sub, lock, calls } = setup();
      await sub.onReceiptCreated({
        saleReceipt: { id: 3, receiptDate: '2026-02-15', closedAt: 'x' },
        trx,
      } as any);
      expect(lock.entryRateIds).toHaveBeenCalledWith('SaleReceipt', [3], trx);
      expect(calls[0]).toEqual([
        { taxRateId: 10, date: '2026-02-15', basis: null },
      ]);
    });

    it('skips a draft receipt (it posts nothing)', async () => {
      const { sub, lock } = setup();
      await sub.onReceiptCreated({
        saleReceipt: { id: 3, receiptDate: '2026-02-15', closedAt: null },
        trx,
      } as any);
      expect(lock.assertOpen).not.toHaveBeenCalled();
    });

    it('edit checks the posted tax before the change', async () => {
      const { sub, lock, calls } = setup();
      await sub.onReceiptEditing({ oldSaleReceipt: { id: 3 }, trx } as any);
      expect(lock.postedHits).toHaveBeenCalledWith('SaleReceipt', [3], trx);
      expect(calls[0]).toEqual(POSTED);
    });

    it('edit checks the saved receipt on its new date', async () => {
      const { sub, calls } = setup([11]);
      await sub.onReceiptEdited({
        saleReceipt: { id: 3, receiptDate: '2026-05-01', closedAt: 'x' },
        trx,
      } as any);
      expect(calls[0]).toEqual([
        { taxRateId: 11, date: '2026-05-01', basis: null },
      ]);
    });

    it('closing a draft checks its lines on its date', async () => {
      const { sub, calls } = setup();
      await sub.onReceiptClosing({
        oldSaleReceipt: { id: 3, receiptDate: '2026-02-15' },
        trx,
      } as any);
      expect(calls[0]).toEqual([
        { taxRateId: 10, date: '2026-02-15', basis: null },
      ]);
    });

    it('delete checks the posted tax', async () => {
      const { sub, lock, calls } = setup();
      await sub.onReceiptDeleting({ oldSaleReceipt: { id: 3 }, trx } as any);
      expect(lock.postedHits).toHaveBeenCalledWith('SaleReceipt', [3], trx);
      expect(calls[0]).toEqual(POSTED);
    });

    it('void checks the posted tax rows of the receipt', async () => {
      const { sub, lock, calls } = setup();
      await sub.onDocumentVoided({
        descriptor: { glTypes: ['SaleReceipt'] },
        documentId: 3,
        trx,
      } as any);
      expect(lock.postedHits).toHaveBeenCalledWith('SaleReceipt', [3], trx);
      expect(calls[0]).toEqual(POSTED);
    });

    it('a filed period refuses the write', async () => {
      const { sub, lock } = setup();
      lock.assertOpen.mockRejectedValueOnce(
        new Error('SALES_TAX_PERIOD_FILED'),
      );
      await expect(
        sub.onReceiptCreated({
          saleReceipt: { id: 3, receiptDate: '2026-02-15', closedAt: 'x' },
          trx,
        } as any),
      ).rejects.toThrow('SALES_TAX_PERIOD_FILED');
    });
  });

  describe('credit memos', () => {
    it('checks an open new credit memo on its date, accrual basis', async () => {
      const { sub, lock, calls } = setup();
      await sub.onCreditNoteCreated({
        creditNote: { id: 4, creditNoteDate: '2026-02-15', openedAt: 'x' },
        trx,
      } as any);
      expect(lock.entryRateIds).toHaveBeenCalledWith('CreditNote', [4], trx);
      expect(calls[0]).toEqual([
        { taxRateId: 10, date: '2026-02-15', basis: 'accrual' },
      ]);
    });

    it('skips a draft credit memo', async () => {
      const { sub, lock } = setup();
      await sub.onCreditNoteCreated({
        creditNote: { id: 4, creditNoteDate: '2026-02-15', openedAt: null },
        trx,
      } as any);
      expect(lock.assertOpen).not.toHaveBeenCalled();
    });

    it('edit checks before and after', async () => {
      const { sub, lock, calls } = setup();
      await sub.onCreditNoteEditing({ oldCreditNote: { id: 4 }, trx } as any);
      await sub.onCreditNoteEdited({
        creditNote: { id: 4, creditNoteDate: '2026-04-02', openedAt: 'x' },
        trx,
      } as any);
      expect(lock.postedHits).toHaveBeenCalledWith('CreditNote', [4], trx);
      expect(calls[0]).toEqual(POSTED);
      expect(calls[1]).toEqual([
        { taxRateId: 10, date: '2026-04-02', basis: 'accrual' },
      ]);
    });

    it('edit also checks the cash tax of its refunds before and after', async () => {
      const { sub, lock, calls } = setup();
      lock.creditNoteRefunds.mockResolvedValue([{ id: 8, date: '2026-05-01' }]);
      await sub.onCreditNoteEditing({ oldCreditNote: { id: 4 }, trx } as any);
      await sub.onCreditNoteEdited({
        creditNote: { id: 4, creditNoteDate: '2026-04-02', openedAt: 'x' },
        trx,
      } as any);
      expect(lock.postedHits).toHaveBeenCalledWith(
        'RefundCreditNote',
        [8],
        trx,
      );
      expect(calls[1]).toEqual([
        { taxRateId: 10, date: '2026-04-02', basis: 'accrual' },
        { taxRateId: 10, date: '2026-05-01', basis: 'cash' },
      ]);
    });

    it('opening a draft checks its lines', async () => {
      const { sub, calls } = setup();
      await sub.onCreditNoteOpening({
        oldCreditNote: { id: 4, creditNoteDate: '2026-02-15' },
        trx,
      } as any);
      expect(calls[0]).toEqual([
        { taxRateId: 10, date: '2026-02-15', basis: 'accrual' },
      ]);
    });

    it('delete checks the posted tax', async () => {
      const { sub, lock } = setup();
      await sub.onCreditNoteDeleting({ oldCreditNote: { id: 4 }, trx } as any);
      expect(lock.postedHits).toHaveBeenCalledWith('CreditNote', [4], trx);
    });

    it('a refund checks the credit memo rates on the refund date, cash basis', async () => {
      const { sub, lock, calls } = setup();
      await sub.onCreditNoteRefundCreating({
        creditNote: { id: 4 },
        newCreditNoteDTO: { date: '2026-02-20', amount: 10 },
        trx,
      } as any);
      expect(lock.entryRateIds).toHaveBeenCalledWith('CreditNote', [4], trx);
      expect(calls[0]).toEqual([
        { taxRateId: 10, date: '2026-02-20', basis: 'cash' },
      ]);
    });

    it('deleting a refund checks its posted cash tax', async () => {
      const { sub, lock } = setup();
      await sub.onCreditNoteRefundDeleting({
        refundCreditId: 8,
        oldRefundCredit: { id: 8 },
        trx,
      } as any);
      expect(lock.postedHits).toHaveBeenCalledWith(
        'RefundCreditNote',
        [8],
        trx,
      );
    });

    it('voiding a refund checks its posted cash tax', async () => {
      const { sub, lock, calls } = setup();
      await sub.onDocumentVoided({
        descriptor: { glTypes: ['RefundCreditNote'] },
        documentId: 8,
        trx,
      } as any);
      expect(lock.postedHits).toHaveBeenCalledWith(
        'RefundCreditNote',
        [8],
        trx,
      );
      expect(calls[0]).toEqual(POSTED);
    });

    it("a refund's cash tax locks a cash agency's filed period, not an accrual one's", () => {
      // A refund moves tax only in the cash basis, so voiding it leaves an accrual agency's
      // filed liability unchanged (the credit memo's accrual rows stay).
      const hits: TaxHit[] = [
        { taxRateId: 10, date: '2026-02-20', basis: 'cash' },
      ];
      const ctx = (basis: 'accrual' | 'cash') => ({
        rateAgency: { 10: 1 },
        components: {},
        agencyBasis: { 1: basis },
        filings: [
          { agencyId: 1, periodStart: '2026-01-01', periodEnd: '2026-03-31' },
        ],
      });
      expect(findFiledPeriod(hits, ctx('accrual'))).toBeNull();
      expect(findFiledPeriod(hits, ctx('cash'))).toMatchObject({
        agencyId: 1,
        date: '2026-02-20',
      });
    });

    it('untaxed credit memos give the lock nothing to check', async () => {
      const { sub, lock } = setup([]);
      await sub.onCreditNoteCreated({
        creditNote: { id: 4, creditNoteDate: '2026-02-15', openedAt: 'x' },
        trx,
      } as any);
      expect(lock.assertOpen).toHaveBeenCalledWith([], trx);
    });
  });
});
