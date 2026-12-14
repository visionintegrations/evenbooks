import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';
import { REFUND_ACCOUNT_INVALID } from '@/modules/ob/Refunds/RefundAccountGuard.subscriber';
import {
  REFUND_RECEIPT_FIELD_READ_ONLY,
  REFUND_RECEIPT_VOIDED,
  RefundReceiptsService,
} from './RefundReceipts.service';

/**
 * A fake transaction: `trx(table)` returns a builder whose reads come from `tables` and whose
 * writes are recorded in `writes` (table, kind, values).
 */
const fakeDb = (tables: Record<string, any[]>) => {
  const writes: { table: string; kind: string; values: any; where?: any }[] =
    [];
  const db: any = jest.fn((table: string) => {
    let where: any = {};
    const b: any = {
      where: jest.fn((k: any, v?: any) => {
        where =
          typeof k === 'string' ? { ...where, [k]: v } : { ...where, ...k };
        return b;
      }),
      forUpdate: jest.fn(() => b),
      first: jest.fn(async () =>
        (tables[table] || []).find((r) =>
          Object.entries(where).every(
            ([k, v]) => r[k] === v || (k === 'id' && r.id === Number(v)),
          ),
        ),
      ),
      insert: jest.fn(async (values: any) => {
        writes.push({ table, kind: 'insert', values });
        return [77];
      }),
      update: jest.fn(async (values: any) => {
        writes.push({ table, kind: 'update', values, where });
        return 1;
      }),
    };
    return b;
  });
  return { db, writes };
};

const taxedDiscountedCreditNote = () =>
  Object.assign(new CreditNote(), {
    id: 5,
    customerId: 3,
    creditNoteNumber: 'CN-5',
    creditNoteDate: '2026-12-14',
    currencyCode: 'USD',
    exchangeRate: 1,
    amount: 100,
    discount: 10,
    discountType: 'amount',
    adjustment: 0,
    taxAmountWithheld: 7.2,
    isInclusiveTax: false,
    refundedAmount: 0,
    invoicesAmount: 0,
    entries: [],
  });

const setup = (
  accounts: any[] = [{ id: 1, accountType: 'bank', slug: null }],
) => {
  const { db, writes } = fakeDb({
    accounts,
    ob_refund_receipts: [
      {
        id: 77,
        creditNoteId: 5,
        refundCreditNoteId: 6,
        customerId: 3,
        refundAccountId: 1,
        amount: 97.2,
        date: '2026-12-14',
        voidedAt: null,
      },
    ],
    refund_credit_note_transactions: [{ id: 6, referenceNo: '1001' }],
    credit_notes: [{ id: 5, creditNoteNumber: 'CN-5' }],
  });
  const log: string[] = [];
  const uow = {
    rolledBack: false,
    withTransaction: jest.fn(async (work: any, outer?: any) => {
      try {
        return await work(outer ?? db);
      } catch (e) {
        uow.rolledBack = true;
        throw e;
      }
    }),
  };
  const createCreditNote = {
    creditCreditNote: jest.fn(async (_dto: any) => {
      log.push('createCreditNote');
      return { id: 5 };
    }),
  };
  const createRefund = {
    createCreditNoteRefund: jest.fn(async () => {
      log.push('createRefund');
      return { id: 6 };
    }),
  };
  const voids = {
    voidDocument: jest.fn(async (descriptor: any) => {
      log.push(`void:${descriptor.type}`);
    }),
  };
  const paymentDetails = {
    put: jest.fn(async () => ({})),
    get: jest.fn(async () => ({ paymentMethod: 'check', checkNumber: '1001' })),
  };
  const creditNoteBuilder: any = {
    findById: jest.fn(() => creditNoteBuilder),
    forUpdate: jest.fn(() => creditNoteBuilder),
    withGraphFetched: jest.fn(() => creditNoteBuilder),
    throwIfNotFound: jest.fn(() => creditNoteBuilder),
    then: (res: any, rej: any) =>
      Promise.resolve(taxedDiscountedCreditNote()).then(res, rej),
  };
  const creditNoteModel: any = () => ({ query: () => creditNoteBuilder });
  const cls = { get: jest.fn(() => 42) };
  const service = new RefundReceiptsService(
    uow as any,
    cls as any,
    createCreditNote as any,
    createRefund as any,
    voids as any,
    paymentDetails as any,
    () => db,
    creditNoteModel,
  );
  return {
    service,
    db,
    writes,
    log,
    uow,
    createCreditNote,
    createRefund,
    voids,
    paymentDetails,
  };
};

const createDto = (overrides: any = {}) =>
  ({
    customerId: 3,
    creditNoteDate: '2026-12-14',
    refundAccountId: 1,
    paymentMethod: 'check',
    checkNumber: '1001',
    discount: 10,
    discountType: 'amount',
    entries: [{ index: 1, itemId: 1, quantity: 1, rate: 100, taxRateId: 2 }],
    ...overrides,
  }) as any;

describe('RefundReceiptsService (P4 D2-D4)', () => {
  it('creates an open credit note, refunds its whole posted total, and links both in one transaction', async () => {
    const t = setup();
    const res = await t.service.create(createDto());

    expect(t.uow.withTransaction).toHaveBeenCalledTimes(1);
    expect(t.log).toEqual(['createCreditNote', 'createRefund']);
    expect(t.createCreditNote.creditCreditNote).toHaveBeenCalledWith(
      expect.objectContaining({ open: true, customerId: 3 }),
      t.db,
    );
    // Not the refund account or payment fields on the credit note.
    const cnDto = t.createCreditNote.creditCreditNote.mock.calls[0][0];
    expect(cnDto).not.toHaveProperty('refundAccountId');
    expect(cnDto).not.toHaveProperty('paymentMethod');
    // Subtotal 100 - discount 10 + tax 7.20 = 97.20 posted to A/R (D9), all refunded.
    expect(t.createRefund.createCreditNoteRefund).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        amount: 97.2,
        fromAccountId: 1,
        referenceNo: '1001',
      }),
      t.db,
    );
    const link = t.writes.find(
      (w) => w.table === 'ob_refund_receipts' && w.kind === 'insert',
    );
    expect(link.values).toMatchObject({
      credit_note_id: 5,
      refund_credit_note_id: 6,
      customer_id: 3,
      refund_account_id: 1,
      amount: 97.2,
      created_by: 42,
    });
    expect(t.paymentDetails.put).toHaveBeenCalledWith(
      'refund_receipt',
      77,
      { paymentMethod: 'check', checkNumber: '1001' },
      t.db,
    );
    expect(res).toMatchObject({ id: 77, voided: false });
  });

  it.each([
    [
      'Undeposited Funds',
      { id: 1, accountType: 'other-current-asset', slug: 'undeposited-funds' },
    ],
    ['A/R', { id: 1, accountType: 'accounts-receivable', slug: null }],
    ['an expense account', { id: 1, accountType: 'expense', slug: null }],
  ])(
    'refuses a refund from %s and creates nothing',
    async (_label, account) => {
      const t = setup([account]);
      await expect(t.service.create(createDto())).rejects.toMatchObject({
        errorType: REFUND_ACCOUNT_INVALID,
      });
      expect(t.createCreditNote.creditCreditNote).not.toHaveBeenCalled();
    },
  );

  it('a failure in the refund step rolls the credit note back (no link row)', async () => {
    const t = setup();
    t.createRefund.createCreditNoteRefund.mockRejectedValueOnce(
      new Error('refund failed'),
    );
    await expect(t.service.create(createDto())).rejects.toThrow(
      'refund failed',
    );
    expect(t.uow.rolledBack).toBe(true);
    expect(t.writes.filter((w) => w.table === 'ob_refund_receipts')).toEqual(
      [],
    );
  });

  it('voids the refund first, then the credit note, after marking the receipt voided', async () => {
    const t = setup();
    await t.service.void(77, 'Entered twice');
    const mark = t.writes.find((w) => w.table === 'ob_refund_receipts');
    expect(mark.values).toMatchObject({
      void_reason: 'Entered twice',
      voided_by: 42,
    });
    expect(t.log).toEqual(['void:RefundCreditNote', 'void:CreditNote']);
    expect((t.voids.voidDocument.mock.calls as any[][])[0][1]).toBe(6);
    expect((t.voids.voidDocument.mock.calls as any[][])[1][1]).toBe(5);
    expect((t.voids.voidDocument.mock.calls as any[][])[0][3]).toBe(t.db);
  });

  it('rolls the whole void back when the second void fails', async () => {
    const t = setup();
    t.voids.voidDocument
      .mockImplementationOnce(async () => undefined)
      .mockRejectedValueOnce(new Error('closed period'));
    await expect(t.service.void(77)).rejects.toThrow('closed period');
    expect(t.uow.rolledBack).toBe(true);
  });

  it('refuses to void or edit a voided refund receipt', async () => {
    const t = setup();
    const { db } = fakeDb({
      ob_refund_receipts: [
        {
          id: 77,
          creditNoteId: 5,
          refundCreditNoteId: 6,
          voidedAt: new Date(),
        },
      ],
    });
    t.uow.withTransaction.mockImplementation(async (work: any) => work(db));
    await expect(t.service.void(77)).rejects.toMatchObject({
      errorType: REFUND_RECEIPT_VOIDED,
    });
    await expect(
      t.service.edit(77, { note: 'x' }, ['note']),
    ).rejects.toMatchObject({
      errorType: REFUND_RECEIPT_VOIDED,
    });
  });

  it('PATCH writes only the text columns, directly (no credit-note edit path)', async () => {
    const t = setup();
    await t.service.edit(
      77,
      {
        note: 'Thanks',
        termsConditions: 'Memo',
        referenceNo: '1002',
        checkNumber: '1002',
      },
      ['note', 'termsConditions', 'referenceNo', 'checkNumber'],
    );
    const updates = t.writes.filter((w) => w.kind === 'update');
    expect(updates.find((w) => w.table === 'credit_notes').values).toEqual({
      note: 'Thanks',
      terms_conditions: 'Memo',
    });
    expect(
      updates.find((w) => w.table === 'refund_credit_note_transactions').values,
    ).toEqual({ reference_no: '1002' });
    expect(t.paymentDetails.put).toHaveBeenCalledWith(
      'refund_receipt',
      77,
      { paymentMethod: undefined, checkNumber: '1002' },
      t.db,
    );
    expect(t.createCreditNote.creditCreditNote).not.toHaveBeenCalled();
    expect(t.voids.voidDocument).not.toHaveBeenCalled();
  });

  it.each([
    ['2002', '2002'],
    ['', 'CN-5'],
  ])(
    'PATCH of check no. %p alone sets the refund reference no. to %p (as create does)',
    async (checkNumber, referenceNo) => {
      const t = setup();
      await t.service.edit(77, { checkNumber }, ['checkNumber']);
      const ref = t.writes.find(
        (w) => w.table === 'refund_credit_note_transactions',
      );
      expect(ref.values).toEqual({ reference_no: referenceNo });
    },
  );

  it('PATCH of a note alone leaves the refund reference no. as is', async () => {
    const t = setup();
    await t.service.edit(77, { note: 'x' }, ['note']);
    expect(
      t.writes.find((w) => w.table === 'refund_credit_note_transactions'),
    ).toBeUndefined();
  });

  it.each([
    ['amount'],
    ['entries'],
    ['creditNoteDate'],
    ['refundAccountId'],
    ['discount'],
  ])('PATCH refuses the money or posting field %s', async (field) => {
    const t = setup();
    await expect(
      t.service.edit(77, { note: 'x' }, ['note', field]),
    ).rejects.toMatchObject({ errorType: REFUND_RECEIPT_FIELD_READ_ONLY });
    expect(t.writes).toEqual([]);
  });
});
