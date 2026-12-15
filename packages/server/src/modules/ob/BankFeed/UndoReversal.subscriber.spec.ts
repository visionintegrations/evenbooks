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
  const sub = new UndoReversalSubscriber({ voidDocument } as any);
  beforeEach(() => voidDocument.mockReset());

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

  it('keeps a created payment another line still matches', async () => {
    const tables = {
      matchedBankTransactions: [
        {
          id: 1,
          uncategorizedTransactionId: 7,
          referenceType: 'Bill',
          referenceId: 3,
        },
        {
          id: 2,
          uncategorizedTransactionId: 7,
          referenceType: 'BillPayment',
          referenceId: 8,
        },
        {
          id: 3,
          uncategorizedTransactionId: 9,
          referenceType: 'Bill',
          referenceId: 3,
        },
        {
          id: 4,
          uncategorizedTransactionId: 9,
          referenceType: 'BillPayment',
          referenceId: 8,
        },
      ],
      billsPaymentsEntries: [{ billPaymentId: 8, billId: 3 }],
      obDocumentVoids: [],
    };
    await sub.voidCreatedPaymentOnUnmatch({
      uncategorizedTransactionId: 7,
      trx: fakeTrx(tables),
    } as any);
    expect(voidDocument).not.toHaveBeenCalled();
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
