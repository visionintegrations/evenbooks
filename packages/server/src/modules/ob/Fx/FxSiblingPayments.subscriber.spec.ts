import 'reflect-metadata';
import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import { events } from '@/common/events/events';
import { FxSiblingPaymentsSubscriber } from './FxSiblingPayments.subscriber';
import { PaymentReceivedGLEntries } from '@/modules/PaymentReceived/commands/PaymentReceivedGLEntries';
import { attachOtherDocPayments } from './fx-other-payments';
import { settlementReliefCents } from './fx-settlement';

/**
 * Evenbooks M8-FX R3: a failed sibling re-post must fail the engine
 * transaction, never be swallowed (A/R or A/P would be left stale).
 */
const listeners = () => {
  const proto = FxSiblingPaymentsSubscriber.prototype as any;
  return Object.getOwnPropertyNames(proto).flatMap((name) =>
    (Reflect.getMetadata(EVENT_LISTENER_METADATA, proto[name]) ?? []).map(
      (m: any) => ({ name, event: m.event, options: m.options }),
    ),
  );
};

describe('FxSiblingPaymentsSubscriber listeners', () => {
  it('listens to payment create/edit/delete and invoice write-off/cancel', () => {
    expect(listeners().map((l) => l.event)).toEqual(
      expect.arrayContaining([
        events.paymentReceive.onCreated,
        events.paymentReceive.onEdited,
        events.paymentReceive.onDeleted,
        events.billPayment.onCreated,
        events.billPayment.onEdited,
        events.billPayment.onDeleted,
        events.saleInvoice.onWrittenoff,
        events.saleInvoice.onWrittenoffCanceled,
      ]),
    );
  });

  it('R14: also listens to credit note and vendor credit apply/unapply', () => {
    expect(listeners().map((l) => l.event)).toEqual(
      expect.arrayContaining([
        events.creditNote.onApplyToInvoicesCreated,
        events.creditNote.onApplyToInvoicesDeleted,
        events.vendorCredit.onApplyToInvoicesCreated,
        events.vendorCredit.onApplyToInvoicesDeleted,
      ]),
    );
  });

  it('every handler rethrows (suppressErrors: false)', () => {
    const all = listeners();
    expect(all.length).toBeGreaterThanOrEqual(12);
    for (const l of all) {
      expect({
        name: l.name,
        suppressErrors: l.options?.suppressErrors,
      }).toEqual({ name: l.name, suppressErrors: false });
    }
  });
});

/**
 * Evenbooks M8-FX R17: a sibling re-post that changes the posting of a
 * payment dated in a locked period goes through the closing-date guard (and
 * its refusal fails the caller's transaction); an unchanged posting passes.
 */
type Row = Record<string, any>;

const unalias = (col: string) => {
  const [from, to] = col.split(/\s+as\s+/i);
  return { from, to: to ?? from };
};

/** A knex stand-in over in-memory tables: where / whereIn / whereNot / select. */
const fakeKnex = (tables: Record<string, Row[]>) => {
  const knex: any = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    const b: any = {
      where: (col: string, val: any) => (
        filters.push((r) => r[col] === val), b
      ),
      whereIn: (col: string, vals: any[]) => (
        filters.push((r) => vals.includes(r[col])), b
      ),
      whereNot: (col: string, val: any) => (
        filters.push((r) => r[col] !== val), b
      ),
      select: async (...cols: string[]) =>
        (tables[table] ?? [])
          .filter((r) => filters.every((f) => f(r)))
          .map((r) =>
            Object.fromEntries(
              cols.map(unalias).map(({ from, to }) => [to, r[from]]),
            ),
          ),
    };
    return b;
  };
  return knex;
};

const LOCKED = Object.assign(new Error('TRANSACTIONS_DATE_LOCKED'), {
  errorType: 'TRANSACTIONS_DATE_LOCKED',
});

/**
 * Invoice 5 (foreign rate) with sibling payment 11 dated 2026-01-15 in a
 * locked period. The rewriter replaces payment 11's ledger rows with `next`.
 */
const setup = (next: Array<{ debit: string; credit: string }>) => {
  const tables: Record<string, Row[]> = {
    sales_invoices: [{ id: 5, exchange_rate: '1.100000000' }],
    payment_receives_entries: [
      { invoice_id: 5, payment_receive_id: 11 },
      { invoice_id: 5, payment_receive_id: 12 },
    ],
    payment_receives: [{ id: 11, payment_date: '2026-01-15' }],
    accounts_transactions: [
      {
        reference_type: 'PaymentReceive',
        reference_id: 11,
        account_id: 1,
        debit: '110.000',
        credit: '0.000',
      },
      {
        reference_type: 'PaymentReceive',
        reference_id: 11,
        account_id: 2,
        debit: '0.000',
        credit: '110.000',
      },
    ],
  };
  const rewriter = {
    rewritePaymentGLEntries: jest.fn(async (id: number) => {
      const keep = tables.accounts_transactions.filter(
        (r) => r.reference_id !== id,
      );
      tables.accounts_transactions = [
        ...keep,
        ...next.map((n, i) => ({
          reference_type: 'PaymentReceive',
          reference_id: id,
          account_id: i + 1,
          ...n,
        })),
      ];
    }),
  };
  const guard = {
    transactionsLockingGuard: jest.fn(async () => {
      throw LOCKED;
    }),
  };
  const moduleRef = { resolve: jest.fn(async () => rewriter) };
  const knex = fakeKnex(tables);
  const trx = knex as any;
  const subscriber = new FxSiblingPaymentsSubscriber(
    moduleRef as any,
    guard as any,
  );
  return { subscriber, rewriter, guard, trx, moduleRef };
};

describe('FxSiblingPaymentsSubscriber.repostSiblings closing-date lock (R17)', () => {
  it('refuses a changed posting in a locked period with the guard error', async () => {
    const { subscriber, guard, trx } = setup([
      { debit: '112.500', credit: '0.000' },
      { debit: '0.000', credit: '112.500' },
    ]);
    await expect(
      subscriber.repostSiblings('receive', 12, [5], trx),
    ).rejects.toBe(LOCKED);
    expect(guard.transactionsLockingGuard).toHaveBeenCalledWith(
      '2026-01-15',
      'sales',
    );
  });

  it('allows an unchanged posting without calling the guard', async () => {
    const { subscriber, guard, rewriter, trx } = setup([
      { debit: '110.000', credit: '0.000' },
      { debit: '0.000', credit: '110.000' },
    ]);
    await expect(
      subscriber.repostSiblings('receive', 12, [5], trx),
    ).resolves.toEqual([11]);
    expect(rewriter.rewritePaymentGLEntries).toHaveBeenCalledWith(11, trx);
    expect(guard.transactionsLockingGuard).not.toHaveBeenCalled();
  });

  it('treats a 0.001 change (3-decimal home currency) as changed', async () => {
    const { subscriber, guard, trx } = setup([
      { debit: '110.001', credit: '0.000' },
      { debit: '0.000', credit: '110.001' },
    ]);
    await expect(
      subscriber.repostSiblings('receive', 12, [5], trx),
    ).rejects.toBe(LOCKED);
    expect(guard.transactionsLockingGuard).toHaveBeenCalledTimes(1);
  });

  it('propagates the refusal through the event handler so the caller rolls back', async () => {
    const changed = [
      { debit: '112.500', credit: '0.000' },
      { debit: '0.000', credit: '112.500' },
    ];
    const payment = setup(changed);
    await expect(
      payment.subscriber.onPaymentReceivedCreated({
        paymentReceive: { id: 12, entries: [{ invoiceId: 5 }] },
        trx: payment.trx,
      }),
    ).rejects.toBe(LOCKED);
    const writeOff = setup(changed);
    await expect(
      writeOff.subscriber.onInvoiceWrittenOff({
        saleInvoiceId: 5,
        trx: writeOff.trx,
      }),
    ).rejects.toBe(LOCKED);
  });

  it('refuses to run without the caller transaction', async () => {
    const { subscriber, rewriter, guard } = setup([
      { debit: '112.500', credit: '0.000' },
      { debit: '0.000', credit: '112.500' },
    ]);
    await expect(
      subscriber.repostSiblings('receive', 12, [5], undefined as any),
    ).rejects.toThrow(/requires the caller's transaction/);
    expect(rewriter.rewritePaymentGLEntries).not.toHaveBeenCalled();
    expect(guard.transactionsLockingGuard).not.toHaveBeenCalled();
  });
});

describe('FxSiblingPaymentsSubscriber GL writer lookup', () => {
  it('resolves a real (non-singleton) GL writer, not the get() placeholder', async () => {
    const { subscriber, rewriter, moduleRef, trx } = setup([
      { debit: '110.000', credit: '0.000' },
      { debit: '0.000', credit: '110.000' },
    ]);
    // Live, get() returned Nest's prototype placeholder: no arrow-function methods.
    (moduleRef as any).get = () => ({});
    await expect(
      subscriber.repostSiblings('receive', 12, [5], trx),
    ).resolves.toEqual([11]);
    expect(moduleRef.resolve).toHaveBeenCalledWith(
      PaymentReceivedGLEntries,
      expect.anything(),
      { strict: false },
    );
    expect(rewriter.rewritePaymentGLEntries).toHaveBeenCalledWith(11, trx);
  });
});

/**
 * Evenbooks M8-FX R14: applying or unapplying a credit note / vendor credit
 * changes what settles the document, so every payment on it is re-posted
 * (paymentId 0 = none excluded).
 */
describe('FxSiblingPaymentsSubscriber credit apply/unapply (R14)', () => {
  const make = () => {
    const subscriber = new FxSiblingPaymentsSubscriber({} as any, {} as any);
    const repost = jest
      .spyOn(subscriber, 'repostSiblings')
      .mockResolvedValue([]);
    return { subscriber, repost };
  };
  const trx = {} as any;

  it('credit note applied to invoices re-posts their payments', async () => {
    const { subscriber, repost } = make();
    await subscriber.onCreditNoteApplied({
      creditNoteAppliedInvoices: [{ invoiceId: 5 }, { invoiceId: 6 }],
      trx,
    });
    expect(repost).toHaveBeenCalledWith('receive', 0, [5, 6], trx);
  });

  it('credit note unapplied re-posts the invoice payments', async () => {
    const { subscriber, repost } = make();
    await subscriber.onCreditNoteUnapplied({
      creditNoteAppliedToInvoice: { invoiceId: 5 },
      trx,
    });
    expect(repost).toHaveBeenCalledWith('receive', 0, [5], trx);
  });

  it('vendor credit applied / unapplied re-posts the bill payments', async () => {
    const { subscriber, repost } = make();
    await subscriber.onVendorCreditApplied({
      vendorCreditAppliedBills: [{ billId: 3 }],
      trx,
    });
    await subscriber.onVendorCreditUnapplied({
      oldCreditAppliedToBill: { billId: 3 },
      trx,
    });
    expect(repost.mock.calls).toEqual([
      ['pay', 0, [3], trx],
      ['pay', 0, [3], trx],
    ]);
  });
});

describe('R14 behaviour: applying a credit re-posts the sibling payment', () => {
  it('the payment that now completes the invoice takes the remaining home balance', async () => {
    // Invoice 5: EUR 100 @1.10 (home 110.00). Payment 11: EUR 60 @1.10.
    // Credit note 3 applies EUR 40 @1.05 (home 42.00) after the payment.
    const tables: Record<string, Row[]> = {
      sales_invoices: [
        { id: 5, exchange_rate: '1.100000000', writtenoff_amount: 0 },
      ],
      payment_receives_entries: [
        { invoice_id: 5, payment_receive_id: 11, payment_amount: 60 },
      ],
      payment_receives: [{ id: 11, payment_date: '2026-03-01' }],
      credit_note_applied_invoice: [],
      credit_notes: [{ id: 3, exchange_rate: '1.050000000' }],
      accounts_transactions: [],
    };
    const knex = fakeKnex(tables);
    const relief = async () => {
      const payment = {
        id: 11,
        exchangeRate: 1.1,
        paymentDate: '2026-03-01',
        entries: [
          {
            invoiceId: 5,
            invoice: { exchangeRate: 1.1 },
            paymentAmount: 60,
          } as any,
        ],
      };
      await attachOtherDocPayments(knex, 'receive', payment);
      const e = payment.entries[0];
      return settlementReliefCents({
        paymentAmount: 60,
        docTotal: 100,
        docRate: 1.1,
        otherPaidAmounts: e.obOtherPaidAmounts,
        otherCredits: e.obOtherCredits,
      });
    };
    const rewriter = {
      rewritePaymentGLEntries: jest.fn(async (id: number) => {
        const cents = await relief();
        const amount = (Number(cents) / 100).toFixed(3);
        tables.accounts_transactions = [
          ...tables.accounts_transactions.filter((r) => r.reference_id !== id),
          {
            reference_type: 'PaymentReceive',
            reference_id: id,
            account_id: 2,
            debit: '0.000',
            credit: amount,
          },
        ];
      }),
    };
    const subscriber = new FxSiblingPaymentsSubscriber(
      { resolve: jest.fn(async () => rewriter) } as any,
      { transactionsLockingGuard: jest.fn(async () => undefined) } as any,
    );
    expect(await relief()).toBe(6600n); // before the credit: plain 66.00

    tables.credit_note_applied_invoice.push({
      invoice_id: 5,
      credit_note_id: 3,
      amount: 40,
    });
    await subscriber.onCreditNoteApplied({
      creditNoteAppliedInvoices: [{ invoiceId: 5 }],
      trx: knex,
    });
    expect(rewriter.rewritePaymentGLEntries).toHaveBeenCalledWith(11, knex);
    // 110.00 - 42.00 = 68.00: A/R(EUR) for invoice 5 ends at exactly 0.00.
    expect(tables.accounts_transactions).toEqual([
      expect.objectContaining({ reference_id: 11, credit: '68.000' }),
    ]);
  });
});
