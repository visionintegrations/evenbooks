import { UndoReversalSubscriber } from './UndoReversal.subscriber';

/** Minimal knex stand-in over in-memory tables (where / whereIn / select / first / update / delete). */
const fakeTrx = (tables: Record<string, any[]>): any => {
  const trx: any = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    const rows = () =>
      (tables[table] || []).filter((r) => filters.every((f) => f(r)));
    const b: any = {
      where: (col: string | Record<string, unknown>, v?: unknown) => {
        if (typeof col === 'string') filters.push((r) => r[col] === v);
        else
          Object.entries(col).forEach(([k, val]) =>
            filters.push((r) => r[k] === val),
          );
        return b;
      },
      whereIn: (col: string, vs: unknown[]) => {
        filters.push((r) => vs.includes(r[col]));
        return b;
      },
      select: async () => rows(),
      first: async () => rows()[0],
      update: async (patch: Record<string, unknown>) => {
        rows().forEach((r) => Object.assign(r, patch));
      },
      delete: async () => {
        const keep = (tables[table] || []).filter(
          (r) => !filters.every((f) => f(r)),
        );
        tables[table] = keep;
      },
    };
    return b;
  };
  return trx;
};

describe('UndoReversalSubscriber (C1u)', () => {
  const voidDocument = jest.fn();
  const unmatchMatchedTransaction = jest.fn();
  const sub = new UndoReversalSubscriber(
    { voidDocument } as any,
    { unmatchMatchedTransaction } as any,
  );
  beforeEach(() => {
    voidDocument.mockReset();
    unmatchMatchedTransaction.mockReset();
  });

  it('voids the cashflow transaction of an uncategorized line and clears its line link', async () => {
    const tables = {
      cashflowTransactions: [{ id: 4, uncategorizedTransactionId: 7 }],
    };
    await sub.voidCashflowTransactionOnUncategorize({
      oldUncategorizedTransactions: [
        { id: 7, categorizeRefType: 'CashflowTransaction', categorizeRefId: 4 },
        { id: 8, categorizeRefType: 'CashflowTransaction', categorizeRefId: 4 },
      ],
      trx: fakeTrx(tables),
    } as any);
    expect(voidDocument).toHaveBeenCalledTimes(1);
    const [descriptor, id, reason, , options] = voidDocument.mock.calls[0];
    expect(descriptor.type).toBe('CashflowTransaction');
    expect([id, reason, options]).toEqual([
      4,
      'Undo',
      { fromBankFeedUndo: true },
    ]);
    expect(
      tables.cashflowTransactions[0].uncategorizedTransactionId,
    ).toBeNull();
  });

  it('leaves bank-feed postings to their own subscriber', async () => {
    await sub.voidCashflowTransactionOnUncategorize({
      oldUncategorizedTransactions: [
        { id: 7, categorizeRefType: 'BankFeedPosting', categorizeRefId: 4 },
      ],
      trx: fakeTrx({}),
    } as any);
    expect(voidDocument).not.toHaveBeenCalled();
  });

  it('voids the payment an invoice match created', async () => {
    const tables = {
      matchedBankTransactions: [
        {
          id: 1,
          uncategorizedTransactionId: 7,
          referenceType: 'SaleInvoice',
          referenceId: 10,
        },
        {
          id: 2,
          uncategorizedTransactionId: 7,
          referenceType: 'PaymentReceive',
          referenceId: 55,
        },
      ],
      paymentReceivesEntries: [{ paymentReceiveId: 55, invoiceId: 10 }],
      obDocumentVoids: [],
    };
    await sub.voidCreatedPaymentOnUnmatch({
      uncategorizedTransactionId: 7,
      trx: fakeTrx(tables),
    } as any);
    expect(voidDocument).toHaveBeenCalledTimes(1);
    const [descriptor, id, reason] = voidDocument.mock.calls[0];
    expect([descriptor.type, id, reason]).toEqual([
      'PaymentReceive',
      55,
      'Unmatch',
    ]);
    expect(tables.matchedBankTransactions).toEqual([]);
  });

  it('unmatches every line of a multi-line match and voids the shared payment once', async () => {
    const link = (id: number, line: number, type: string, ref: number) => ({
      id,
      uncategorizedTransactionId: line,
      referenceType: type,
      referenceId: ref,
    });
    const tables: Record<string, any[]> = {
      matchedBankTransactions: [
        link(1, 7, 'Bill', 3),
        link(2, 7, 'BillPayment', 8),
        link(3, 9, 'Bill', 3),
        link(4, 9, 'BillPayment', 8),
        link(5, 11, 'Bill', 3),
        link(6, 11, 'BillPayment', 8),
        link(7, 20, 'Expense', 40),
      ],
      billsPaymentsEntries: [{ billPaymentId: 8, billId: 3 }],
      obDocumentVoids: [],
    };
    const trx = fakeTrx(tables);
    // The engine command: removes the line's link rows (this subscriber's own nested run is not simulated).
    unmatchMatchedTransaction.mockImplementation(async (line: number, t) => {
      expect(t).toBe(trx);
      tables.matchedBankTransactions = tables.matchedBankTransactions.filter(
        (r) => r.uncategorizedTransactionId !== line,
      );
    });
    await sub.voidCreatedPaymentOnUnmatch({
      uncategorizedTransactionId: 7,
      trx,
    } as any);
    expect(unmatchMatchedTransaction.mock.calls.map((c) => c[0])).toEqual([
      9, 11,
    ]);
    expect(voidDocument).toHaveBeenCalledTimes(1);
    const [descriptor, id, reason, passedTrx] = voidDocument.mock.calls[0];
    expect([descriptor.type, id, reason]).toEqual([
      'BillPayment',
      8,
      'Unmatch',
    ]);
    expect(passedTrx).toBe(trx);
    // An unrelated line's match is untouched.
    expect(tables.matchedBankTransactions.map((r) => r.id)).toEqual([7]);
  });

  it('releases the lines of one side of a transfer and leaves the other side matched', async () => {
    const link = (id: number, line: number) => ({
      id,
      uncategorizedTransactionId: line,
      referenceType: 'CashflowTransaction',
      referenceId: 4,
    });
    const tables: Record<string, any[]> = {
      matchedBankTransactions: [link(1, 7), link(2, 9), link(3, 30)],
      uncategorizedCashflowTransactions: [
        { id: 7, accountId: 1 },
        { id: 9, accountId: 1 },
        { id: 30, accountId: 2 },
      ],
      obDocumentVoids: [],
    };
    await sub.voidCreatedPaymentOnUnmatch({
      uncategorizedTransactionId: 7,
      trx: fakeTrx(tables),
    } as any);
    expect(unmatchMatchedTransaction.mock.calls.map((c) => c[0])).toEqual([9]);
    expect(voidDocument).not.toHaveBeenCalled();
  });

  it('does not void again when a nested group unmatch already voided the payment', async () => {
    const tables: Record<string, any[]> = {
      matchedBankTransactions: [
        {
          id: 1,
          uncategorizedTransactionId: 7,
          referenceType: 'SaleInvoice',
          referenceId: 10,
        },
        {
          id: 2,
          uncategorizedTransactionId: 7,
          referenceType: 'PaymentReceive',
          referenceId: 55,
        },
        {
          id: 3,
          uncategorizedTransactionId: 9,
          referenceType: 'SaleInvoice',
          referenceId: 10,
        },
        {
          id: 4,
          uncategorizedTransactionId: 9,
          referenceType: 'PaymentReceive',
          referenceId: 55,
        },
      ],
      paymentReceivesEntries: [{ paymentReceiveId: 55, invoiceId: 10 }],
      obDocumentVoids: [],
    };
    // The nested run for line 9 removes its rows and voids the payment.
    unmatchMatchedTransaction.mockImplementation(async (line: number) => {
      tables.matchedBankTransactions = tables.matchedBankTransactions.filter(
        (r) => r.uncategorizedTransactionId !== line,
      );
      tables.obDocumentVoids.push({
        id: 1,
        documentType: 'PaymentReceive',
        documentId: 55,
      });
    });
    await sub.voidCreatedPaymentOnUnmatch({
      uncategorizedTransactionId: 7,
      trx: fakeTrx(tables),
    } as any);
    expect(unmatchMatchedTransaction).toHaveBeenCalledTimes(1);
    expect(voidDocument).not.toHaveBeenCalled();
    expect(tables.matchedBankTransactions).toEqual([]);
  });

  it.each(['PaymentReceive', 'BillPayment', 'Expense'])(
    'unmatches every line matched together to a recorded %s and voids nothing',
    async (type) => {
      const link = (id: number, line: number, ref: number) => ({
        id,
        uncategorizedTransactionId: line,
        referenceType: type,
        referenceId: ref,
      });
      const tables: Record<string, any[]> = {
        matchedBankTransactions: [link(1, 7, 3), link(2, 9, 3), link(3, 20, 4)],
        paymentReceivesEntries: [{ paymentReceiveId: 3, invoiceId: 10 }],
        billsPaymentsEntries: [{ billPaymentId: 3, billId: 10 }],
      };
      await sub.voidCreatedPaymentOnUnmatch({
        uncategorizedTransactionId: 7,
        trx: fakeTrx(tables),
      } as any);
      expect(unmatchMatchedTransaction.mock.calls.map((c) => c[0])).toEqual([
        9,
      ]);
      expect(voidDocument).not.toHaveBeenCalled();
    },
  );

  it('keeps a separate match of the same invoice', async () => {
    const link = (id: number, line: number, type: string, ref: number) => ({
      id,
      uncategorizedTransactionId: line,
      referenceType: type,
      referenceId: ref,
    });
    const tables: Record<string, any[]> = {
      matchedBankTransactions: [
        link(1, 7, 'SaleInvoice', 10),
        link(2, 7, 'PaymentReceive', 55),
        link(3, 9, 'SaleInvoice', 10),
        link(4, 9, 'PaymentReceive', 56),
      ],
      paymentReceivesEntries: [
        { paymentReceiveId: 55, invoiceId: 10 },
        { paymentReceiveId: 56, invoiceId: 10 },
      ],
      obDocumentVoids: [],
    };
    await sub.voidCreatedPaymentOnUnmatch({
      uncategorizedTransactionId: 7,
      trx: fakeTrx(tables),
    } as any);
    expect(unmatchMatchedTransaction).not.toHaveBeenCalled();
    expect(voidDocument.mock.calls.map((c) => c[1])).toEqual([55]);
    expect(tables.matchedBankTransactions.map((r) => r.id)).toEqual([3, 4]);
  });

  it('leaves a directly matched document and its link rows to the engine', async () => {
    const tables = {
      matchedBankTransactions: [
        {
          id: 1,
          uncategorizedTransactionId: 7,
          referenceType: 'PaymentReceive',
          referenceId: 55,
        },
      ],
      paymentReceivesEntries: [{ paymentReceiveId: 55, invoiceId: 10 }],
    };
    await sub.voidCreatedPaymentOnUnmatch({
      uncategorizedTransactionId: 7,
      trx: fakeTrx(tables),
    } as any);
    expect(voidDocument).not.toHaveBeenCalled();
    expect(tables.matchedBankTransactions).toHaveLength(1);
  });
});
