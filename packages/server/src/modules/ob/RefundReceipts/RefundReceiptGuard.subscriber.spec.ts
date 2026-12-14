import {
  REFUND_RECEIPT_MANAGED,
  RefundReceiptGuardSubscriber,
} from './RefundReceiptGuard.subscriber';

/** A transaction whose `ob_refund_receipts` lookup matches `rows` on the given where. */
const trxWith = (rows: any[]) => {
  const fn: any = jest.fn(() => {
    let where: any = {};
    const b: any = {
      where: jest.fn((w: any) => {
        where = w;
        return b;
      }),
      first: jest.fn(async () =>
        rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)),
      ),
    };
    return b;
  });
  return fn;
};

const live = {
  id: 1,
  credit_note_id: 5,
  refund_credit_note_id: 6,
  voided_at: null,
};

describe('RefundReceiptGuard (P4 D3)', () => {
  const guard = new RefundReceiptGuardSubscriber(() => trxWith([]) as any);
  const owned = trxWith([live]);
  const voidedTrx = trxWith([{ ...live, voided_at: undefined }]);

  const cases: [string, (trx: any) => Promise<void>][] = [
    [
      'edit',
      (trx) =>
        guard.guardEditing({
          oldCreditNote: { id: 5 } as any,
          creditNoteEditDTO: {} as any,
          trx,
        }),
    ],
    [
      'delete',
      (trx) =>
        guard.guardDeleting({
          oldCreditNote: { id: 5 } as any,
          tenantId: 1,
          trx,
        }),
    ],
    [
      'refund create',
      (trx) =>
        guard.guardRefundCreating({
          creditNote: { id: 5 } as any,
          newCreditNoteDTO: {} as any,
          trx,
        }),
    ],
    [
      'refund delete',
      (trx) =>
        guard.guardRefundDeleting({
          refundCreditId: 6,
          oldRefundCredit: {} as any,
          trx,
        }),
    ],
    [
      'apply to invoices',
      (trx) =>
        guard.guardApplyToInvoices({
          creditNote: { id: 5 } as any,
          creditNoteAppliedInvoices: [],
          trx,
        }),
    ],
  ];

  it.each(cases)(
    'refuses %s on a half a live refund receipt owns',
    async (_l, run) => {
      await expect(run(owned)).rejects.toMatchObject({
        errorType: REFUND_RECEIPT_MANAGED,
      });
    },
  );

  it.each(cases)(
    'allows %s once the refund receipt is voided',
    async (_l, run) => {
      // The lookup filters on voided_at = null, so a voided row no longer matches.
      await expect(run(voidedTrx)).resolves.toBeUndefined();
    },
  );

  it.each(cases)(
    'allows %s on a credit note no refund receipt owns',
    async (_l, run) => {
      await expect(run(trxWith([]))).resolves.toBeUndefined();
    },
  );
});
