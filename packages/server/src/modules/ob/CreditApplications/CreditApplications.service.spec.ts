import { CreditApplicationsService } from './CreditApplications.service';
import {
  BILL_EXCEEDS_DUE,
  CREDIT_APPLICATION_INVALID,
  CREDIT_EXCEEDS_REMAINING,
  INVOICE_EXCEEDS_DUE,
} from './CreditApplications.rules';

/** A model proxy whose locked query resolves `rows`, recording the calls in `log`. */
const modelOf = (name: string, rows: any[], log: string[]) => {
  const calls: any = { whereIn: [] as any[], orderBy: [] as any[] };
  const builder: any = {
    whereIn: jest.fn((col: string, ids: number[]) => {
      calls.whereIn.push(ids);
      return builder;
    }),
    orderBy: jest.fn((col: string) => {
      calls.orderBy.push(col);
      return builder;
    }),
    forUpdate: jest.fn(() => {
      log.push(`lock:${name}`);
      return builder;
    }),
    withGraphFetched: jest.fn(() => builder),
    then: (resolve: any, reject: any) =>
      Promise.resolve(
        rows.filter((r) =>
          (calls.whereIn[calls.whereIn.length - 1] || []).includes(r.id),
        ),
      ).then(resolve, reject),
  };
  const proxy: any = () => ({ query: jest.fn(() => builder) });
  proxy.calls = calls;
  return proxy;
};

/** A transaction stub (refund-document lookup finds none) and a UnitOfWork that records rollbacks. */
const trx: any = jest.fn(() => {
  const b: any = {
    whereIn: () => b,
    where: () => b,
    select: () => Promise.resolve([]),
  };
  return b;
});

const setup = (data: {
  invoices?: any[];
  creditNotes?: any[];
  payments?: any[];
  bills?: any[];
  vendorCredits?: any[];
}) => {
  const log: string[] = [];
  const uow = {
    rolledBack: false,
    committed: false,
    withTransaction: jest.fn(async (work: any, outer?: any) => {
      try {
        const r = await work(outer ?? trx);
        uow.committed = true;
        return r;
      } catch (e) {
        uow.rolledBack = true;
        throw e;
      }
    }),
  };
  const applyCreditNote = {
    applyCreditNoteToInvoices: jest.fn(async () => {
      log.push('apply:creditNote');
    }),
  };
  const applyVendorCredit = {
    applyVendorCreditToBills: jest.fn(async () => {
      log.push('apply:vendorCredit');
    }),
  };
  const createPaymentReceived = {
    createPaymentReceived: jest.fn(async () => {
      log.push('create:payment');
      return { id: 900 };
    }),
  };
  const createBillPayment = {
    createBillPayment: jest.fn(async () => {
      log.push('create:billPayment');
      return { id: 901 };
    }),
  };
  const customerCredits = {
    applyCredit: jest.fn(async (dto: any) => {
      log.push('apply:unapplied');
      return { paymentReceivedId: dto.paymentReceivedId };
    }),
  };
  const invoiceModel = modelOf('invoices', data.invoices || [], log);
  const creditNoteModel = modelOf('creditNotes', data.creditNotes || [], log);
  const paymentModel = modelOf('payments', data.payments || [], log);
  const billModel = modelOf('bills', data.bills || [], log);
  const vendorCreditModel = modelOf(
    'vendorCredits',
    data.vendorCredits || [],
    log,
  );
  const service = new CreditApplicationsService(
    uow as any,
    applyCreditNote as any,
    applyVendorCredit as any,
    createPaymentReceived as any,
    createBillPayment as any,
    customerCredits as any,
    invoiceModel,
    billModel,
    creditNoteModel,
    vendorCreditModel,
    paymentModel,
  );
  return {
    service,
    log,
    uow,
    applyCreditNote,
    applyVendorCredit,
    createPaymentReceived,
    createBillPayment,
    customerCredits,
    invoiceModel,
    creditNoteModel,
  };
};

const invoice = (id: number, due: number, customerId = 1) => ({
  id,
  customerId,
  dueAmount: due,
});
const creditNote = (id: number, remaining: number, customerId = 1) => ({
  id,
  customerId,
  openedAt: '2026-12-01',
  creditsRemaining: remaining,
});
const payment = (entries: [number, number][], customerId = 1) => ({
  customerId,
  paymentDate: '2026-12-14',
  depositAccountId: 5,
  amount: entries.reduce((a, [, v]) => a + v, 0),
  entries: entries.map(([invoiceId, paymentAmount]) => ({
    invoiceId,
    paymentAmount,
  })),
});

describe('CreditApplicationsService.receivePayment (P4 D5)', () => {
  it('applies a credit memo then creates the payment, in one transaction', async () => {
    const t = setup({
      invoices: [invoice(10, 108)],
      creditNotes: [creditNote(20, 30)],
    });
    const res = await t.service.receivePayment({
      customerId: 1,
      payment: payment([[10, 78]]) as any,
      creditMemos: [
        { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 30 }] },
      ],
    });
    expect(res).toMatchObject({ paymentReceivedId: 900, creditNoteIds: [20] });
    expect(t.log).toEqual([
      'lock:invoices',
      'lock:creditNotes',
      'apply:creditNote',
      'create:payment',
    ]);
    expect(t.uow.withTransaction).toHaveBeenCalledTimes(1);
    expect(t.applyCreditNote.applyCreditNoteToInvoices).toHaveBeenCalledWith(
      20,
      { entries: [{ invoiceId: 10, amount: 30 }] },
      trx,
    );
    expect(t.createPaymentReceived.createPaymentReceived).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: 1 }),
      trx,
    );
  });

  it('credits only: no payment is created', async () => {
    const t = setup({
      invoices: [invoice(10, 30)],
      creditNotes: [creditNote(20, 30)],
    });
    const res = await t.service.receivePayment({
      customerId: 1,
      payment: null,
      creditMemos: [
        { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 30 }] },
      ],
    });
    expect(res.paymentReceivedId).toBeNull();
    expect(
      t.createPaymentReceived.createPaymentReceived,
    ).not.toHaveBeenCalled();
  });

  it('refuses duplicate credit ids before any lock', async () => {
    const t = setup({ invoices: [invoice(10, 100)] });
    await expect(
      t.service.receivePayment({
        customerId: 1,
        creditMemos: [
          { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 5 }] },
          { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 5 }] },
        ],
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_APPLICATION_INVALID });
    expect(t.log).toEqual([]);
    expect(t.uow.withTransaction).not.toHaveBeenCalled();
  });

  it('refuses an invoice of another customer', async () => {
    const t = setup({
      invoices: [invoice(10, 100, 2)],
      creditNotes: [creditNote(20, 30)],
    });
    await expect(
      t.service.receivePayment({
        customerId: 1,
        creditMemos: [
          { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 5 }] },
        ],
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_APPLICATION_INVALID });
    expect(t.applyCreditNote.applyCreditNoteToInvoices).not.toHaveBeenCalled();
  });

  it('refuses a credit memo of another customer, and a draft one', async () => {
    for (const note of [
      creditNote(20, 30, 2),
      { ...creditNote(20, 30), openedAt: null },
    ]) {
      const t = setup({ invoices: [invoice(10, 100)], creditNotes: [note] });
      await expect(
        t.service.receivePayment({
          customerId: 1,
          creditMemos: [
            { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 5 }] },
          ],
        }),
      ).rejects.toMatchObject({ errorType: CREDIT_APPLICATION_INVALID });
    }
  });

  it('refuses a payment for another customer', async () => {
    const t = setup({ invoices: [invoice(10, 100)] });
    await expect(
      t.service.receivePayment({
        customerId: 1,
        payment: payment([[10, 5]], 2) as any,
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_APPLICATION_INVALID });
  });

  it('two entries on one invoice that each fit but together exceed the due amount are refused', async () => {
    const t = setup({
      invoices: [invoice(10, 100)],
      creditNotes: [creditNote(20, 60), creditNote(21, 60)],
    });
    await expect(
      t.service.receivePayment({
        customerId: 1,
        creditMemos: [
          { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 60 }] },
          { creditNoteId: 21, entries: [{ invoiceId: 10, amount: 60 }] },
        ],
      }),
    ).rejects.toMatchObject({ errorType: INVOICE_EXCEEDS_DUE });
    expect(t.applyCreditNote.applyCreditNoteToInvoices).not.toHaveBeenCalled();
  });

  it('a credit plus the payment above the due amount is refused', async () => {
    const t = setup({
      invoices: [invoice(10, 108)],
      creditNotes: [creditNote(20, 30)],
    });
    await expect(
      t.service.receivePayment({
        customerId: 1,
        payment: payment([[10, 80]]) as any,
        creditMemos: [
          { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 30 }] },
        ],
      }),
    ).rejects.toMatchObject({ errorType: INVOICE_EXCEEDS_DUE });
  });

  it('a credit spread over several invoices beyond its remaining credit is refused', async () => {
    const t = setup({
      invoices: [invoice(10, 100), invoice(11, 100)],
      creditNotes: [creditNote(20, 30)],
    });
    await expect(
      t.service.receivePayment({
        customerId: 1,
        creditMemos: [
          {
            creditNoteId: 20,
            entries: [
              { invoiceId: 10, amount: 20 },
              { invoiceId: 11, amount: 10.01 },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_EXCEEDS_REMAINING });
  });

  it('locks invoices then credits, each by ascending id', async () => {
    const t = setup({
      invoices: [invoice(10, 100), invoice(11, 100)],
      creditNotes: [creditNote(20, 50), creditNote(21, 50)],
    });
    await t.service.receivePayment({
      customerId: 1,
      creditMemos: [
        { creditNoteId: 21, entries: [{ invoiceId: 11, amount: 5 }] },
        { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 5 }] },
      ],
    });
    expect(t.invoiceModel.calls.whereIn[0]).toEqual([10, 11]);
    expect(t.creditNoteModel.calls.whereIn[0]).toEqual([20, 21]);
    expect(t.invoiceModel.calls.orderBy).toContain('id');
    expect(t.log.slice(0, 2)).toEqual(['lock:invoices', 'lock:creditNotes']);
    expect(
      t.applyCreditNote.applyCreditNoteToInvoices.mock.calls.map(
        (c: any[]) => c[0],
      ),
    ).toEqual([20, 21]);
  });

  it('rolls everything back when the payment create throws', async () => {
    const t = setup({
      invoices: [invoice(10, 108)],
      creditNotes: [creditNote(20, 30)],
    });
    t.createPaymentReceived.createPaymentReceived.mockRejectedValueOnce(
      new Error('payment failed'),
    );
    await expect(
      t.service.receivePayment({
        customerId: 1,
        payment: payment([[10, 78]]) as any,
        creditMemos: [
          { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 30 }] },
        ],
      }),
    ).rejects.toThrow('payment failed');
    expect(t.uow.rolledBack).toBe(true);
    expect(t.uow.committed).toBe(false);
  });

  it('rolls back when a credit sync subscriber throws inside the apply', async () => {
    const t = setup({
      invoices: [invoice(10, 108)],
      creditNotes: [creditNote(20, 30)],
    });
    t.applyCreditNote.applyCreditNoteToInvoices.mockRejectedValueOnce(
      new Error('sync failed'),
    );
    await expect(
      t.service.receivePayment({
        customerId: 1,
        payment: payment([[10, 78]]) as any,
        creditMemos: [
          { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 30 }] },
        ],
      }),
    ).rejects.toThrow('sync failed');
    expect(t.uow.rolledBack).toBe(true);
    expect(
      t.createPaymentReceived.createPaymentReceived,
    ).not.toHaveBeenCalled();
  });

  it('applies an unapplied payment through CustomerCredits with the outer transaction', async () => {
    const t = setup({
      invoices: [invoice(10, 50)],
      payments: [
        {
          id: 30,
          customerId: 1,
          amount: 40,
          entries: [{ invoiceId: 9, paymentAmount: 10 }],
        },
      ],
    });
    await t.service.receivePayment({
      customerId: 1,
      unappliedPayments: [
        { paymentReceivedId: 30, entries: [{ invoiceId: 10, amount: 30 }] },
      ],
    });
    expect(t.customerCredits.applyCredit).toHaveBeenCalledWith(
      { paymentReceivedId: 30, entries: [{ invoiceId: 10, amount: 30 }] },
      trx,
    );
  });

  it('refuses an unapplied payment used beyond its unapplied amount', async () => {
    const t = setup({
      invoices: [invoice(10, 50)],
      payments: [
        {
          id: 30,
          customerId: 1,
          amount: 40,
          entries: [{ invoiceId: 9, paymentAmount: 10 }],
        },
      ],
    });
    await expect(
      t.service.receivePayment({
        customerId: 1,
        unappliedPayments: [
          {
            paymentReceivedId: 30,
            entries: [{ invoiceId: 10, amount: 30.01 }],
          },
        ],
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_EXCEEDS_REMAINING });
  });

  it('uses the caller transaction (idempotency) when given', async () => {
    const outer: any = trx;
    const t = setup({
      invoices: [invoice(10, 30)],
      creditNotes: [creditNote(20, 30)],
    });
    await t.service.receivePayment(
      {
        customerId: 1,
        creditMemos: [
          { creditNoteId: 20, entries: [{ invoiceId: 10, amount: 30 }] },
        ],
      },
      outer,
    );
    expect(t.uow.withTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      outer,
    );
  });
});

describe('CreditApplicationsService.payBills (P4 D5)', () => {
  const bill = (id: number, due: number, vendorId = 7) => ({
    id,
    vendorId,
    dueAmount: due,
  });
  const vendorCredit = (id: number, remaining: number, vendorId = 7) => ({
    id,
    vendorId,
    openedAt: '2026-12-01',
    creditsRemaining: remaining,
  });
  const billPayment = (vendorId: number, entries: [number, number][]) => ({
    vendorId,
    paymentAccountId: 3,
    paymentDate: '2026-12-14',
    entries: entries.map(([billId, paymentAmount]) => ({
      billId,
      paymentAmount,
    })),
  });

  it('applies the vendor credit then pays the rest', async () => {
    const t = setup({
      bills: [bill(40, 200)],
      vendorCredits: [vendorCredit(50, 50)],
    });
    const res = await t.service.payBills({
      payments: [billPayment(7, [[40, 150]])] as any,
      vendorCredits: [
        { vendorCreditId: 50, entries: [{ billId: 40, amount: 50 }] },
      ],
    });
    expect(res).toEqual({ billPaymentIds: [901], vendorCreditIds: [50] });
    expect(t.log).toEqual([
      'lock:bills',
      'lock:vendorCredits',
      'apply:vendorCredit',
      'create:billPayment',
    ]);
  });

  it('refuses a bill of another vendor', async () => {
    const t = setup({
      bills: [bill(40, 200, 8)],
      vendorCredits: [vendorCredit(50, 50)],
    });
    await expect(
      t.service.payBills({
        vendorCredits: [
          { vendorCreditId: 50, entries: [{ billId: 40, amount: 50 }] },
        ],
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_APPLICATION_INVALID });
  });

  it('refuses credit plus payment above the bill due amount', async () => {
    const t = setup({
      bills: [bill(40, 200)],
      vendorCredits: [vendorCredit(50, 50)],
    });
    await expect(
      t.service.payBills({
        payments: [billPayment(7, [[40, 150.01]])] as any,
        vendorCredits: [
          { vendorCreditId: 50, entries: [{ billId: 40, amount: 50 }] },
        ],
      }),
    ).rejects.toMatchObject({ errorType: BILL_EXCEEDS_DUE });
    expect(t.applyVendorCredit.applyVendorCreditToBills).not.toHaveBeenCalled();
  });

  it('refuses a vendor credit used beyond its remaining credit', async () => {
    const t = setup({
      bills: [bill(40, 200), bill(41, 200)],
      vendorCredits: [vendorCredit(50, 50)],
    });
    await expect(
      t.service.payBills({
        vendorCredits: [
          {
            vendorCreditId: 50,
            entries: [
              { billId: 40, amount: 30 },
              { billId: 41, amount: 21 },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_EXCEEDS_REMAINING });
  });

  it('refuses two payments for one vendor and duplicate vendor credits', async () => {
    const t = setup({ bills: [bill(40, 200)] });
    await expect(
      t.service.payBills({
        payments: [
          billPayment(7, [[40, 10]]),
          billPayment(7, [[40, 10]]),
        ] as any,
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_APPLICATION_INVALID });
    await expect(
      t.service.payBills({
        vendorCredits: [
          { vendorCreditId: 50, entries: [{ billId: 40, amount: 1 }] },
          { vendorCreditId: 50, entries: [{ billId: 40, amount: 1 }] },
        ],
      }),
    ).rejects.toMatchObject({ errorType: CREDIT_APPLICATION_INVALID });
    expect(t.uow.withTransaction).not.toHaveBeenCalled();
  });

  it('rolls back the credit apply when a bill payment throws', async () => {
    const t = setup({
      bills: [bill(40, 200)],
      vendorCredits: [vendorCredit(50, 50)],
    });
    t.createBillPayment.createBillPayment.mockRejectedValueOnce(
      new Error('boom'),
    );
    await expect(
      t.service.payBills({
        payments: [billPayment(7, [[40, 150]])] as any,
        vendorCredits: [
          { vendorCreditId: 50, entries: [{ billId: 40, amount: 50 }] },
        ],
      }),
    ).rejects.toThrow('boom');
    expect(t.uow.rolledBack).toBe(true);
  });
});
