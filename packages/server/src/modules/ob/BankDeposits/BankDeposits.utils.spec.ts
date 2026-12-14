import {
  BankDepositError,
  buildBankDepositEntries,
  computeDepositTotals,
  depositedItemUnchanged,
  isAfterDay,
  validatePaymentReceivedAmounts,
  mergeCreditEntries,
  reverseEntries,
  reverseStoredRows,
  toMilli,
  validateLineContacts,
  unappliedMilli,
} from './BankDeposits.utils';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

const sum = (rows: any[], k: 'debit' | 'credit') =>
  rows.reduce((a, r) => a + toMilli(r[k]), 0);

describe('A5 computeDepositTotals', () => {
  it('total = items + lines - cash back (design example 3)', () => {
    const t = computeDepositTotals({
      items: [{ amount: 300 }, { amount: 120 }],
      lines: [{ amount: 5 }],
      cashBackAmount: 25,
    });
    expect(t).toEqual({ subtotal: 425, total: 400 });
  });

  it('avoids float drift', () => {
    const t = computeDepositTotals({
      items: [{ amount: 0.1 }, { amount: 0.2 }],
      lines: [],
    });
    expect(t.total).toBe(0.3);
  });

  it('rejects an empty deposit', () => {
    expect(codeOf(() => computeDepositTotals({ items: [], lines: [] }))).toBe(
      BankDepositError.DEPOSIT_EMPTY,
    );
  });

  it('rejects a zero line', () => {
    expect(
      codeOf(() =>
        computeDepositTotals({
          items: [{ amount: 10 }],
          lines: [{ amount: 0 }],
        }),
      ),
    ).toBe(BankDepositError.DEPOSIT_LINE_AMOUNT_INVALID);
  });

  it('rejects cash back above the subtotal or negative', () => {
    expect(
      codeOf(() =>
        computeDepositTotals({
          items: [{ amount: 10 }],
          lines: [],
          cashBackAmount: 10.01,
        }),
      ),
    ).toBe(BankDepositError.CASH_BACK_INVALID);
    expect(
      codeOf(() =>
        computeDepositTotals({
          items: [{ amount: 10 }],
          lines: [],
          cashBackAmount: -1,
        }),
      ),
    ).toBe(BankDepositError.CASH_BACK_INVALID);
  });

  it('rejects a total that is not positive', () => {
    expect(
      codeOf(() =>
        computeDepositTotals({
          items: [{ amount: 10 }],
          lines: [{ amount: -10 }],
        }),
      ),
    ).toBe(BankDepositError.DEPOSIT_TOTAL_NOT_POSITIVE);
    expect(
      codeOf(() =>
        computeDepositTotals({
          items: [{ amount: 10 }],
          lines: [],
          cashBackAmount: 10,
        }),
      ),
    ).toBe(BankDepositError.DEPOSIT_TOTAL_NOT_POSITIVE);
  });
});

describe('A5 buildBankDepositEntries', () => {
  const deposit = {
    id: 7,
    depositAccountId: 1,
    depositDate: '2026-12-01',
    referenceNo: 'DEP-1',
    currencyCode: 'USD',
    total: 400,
    cashBackAccountId: 40,
    cashBackAmount: 25,
    userId: 3,
    branchId: null,
  };
  const lines = [
    { index: 1, type: 'payment_received', accountId: 2, amount: 300 },
    { index: 2, type: 'sale_receipt', accountId: 2, amount: 120 },
    { index: 3, type: 'other', accountId: 30, amount: 5 },
  ];
  const normals = { 1: 'debit', 2: 'debit', 30: 'credit', 40: 'debit' };

  it('posts Dr bank + cash back, Cr undeposited funds + lines, balanced', () => {
    const e = buildBankDepositEntries(deposit as any, lines as any, normals);
    expect(sum(e, 'debit')).toBe(sum(e, 'credit'));
    expect(sum(e, 'debit')).toBe(425000);
    const bank = e.filter((r) => r.accountId === 1);
    expect(bank).toHaveLength(1);
    expect(bank[0].debit).toBe(400);
    expect(e.find((r) => r.accountId === 40)?.debit).toBe(25);
    expect(
      e.filter((r) => r.accountId === 2).reduce((a, r) => a + r.credit, 0),
    ).toBe(420);
    expect(e.find((r) => r.accountId === 30)?.credit).toBe(5);
    e.forEach((r) => {
      expect(r.transactionType).toBe('BankDeposit');
      expect(r.transactionId).toBe(7);
      expect(r.date).toBe('2026-12-01');
      expect(r.exchangeRate).toBe(1);
    });
    expect(e.find((r) => r.accountId === 30)?.accountNormal).toBe('credit');
  });

  it('puts each line on its received-from customer (a deposit splits per customer)', () => {
    const e = buildBankDepositEntries(
      {
        ...deposit,
        total: 33,
        cashBackAmount: 0,
        cashBackAccountId: null,
      } as any,
      [
        {
          index: 1,
          type: 'payment_received',
          accountId: 2,
          amount: 11,
          receivedFromId: 501,
        },
        {
          index: 2,
          type: 'payment_received',
          accountId: 2,
          amount: 22,
          receivedFromId: 502,
        },
      ] as any,
      normals,
    );
    const uf = e.filter((r) => r.accountId === 2);
    expect(uf.map((r) => [r.contactId, r.credit])).toEqual([
      [501, 11],
      [502, 22],
    ]);
    expect(e.find((r) => r.accountId === 1)?.contactId).toBeUndefined();
  });

  it('posts a negative extra line as a debit', () => {
    const e = buildBankDepositEntries(
      {
        ...deposit,
        total: 98,
        cashBackAmount: 0,
        cashBackAccountId: null,
      } as any,
      [
        { index: 1, type: 'payment_received', accountId: 2, amount: 100 },
        { index: 2, type: 'other', accountId: 40, amount: -2 },
      ] as any,
      normals,
    );
    expect(e.find((r) => r.accountId === 40)).toMatchObject({
      debit: 2,
      credit: 0,
    });
    expect(sum(e, 'debit')).toBe(sum(e, 'credit'));
    expect(e.some((r) => r.debit === 0 && r.credit === 0)).toBe(false);
  });

  it('refuses to build an unbalanced ledger', () => {
    expect(
      codeOf(() =>
        buildBankDepositEntries(
          { ...deposit, total: 401 } as any,
          lines as any,
          normals,
        ),
      ),
    ).toBe(BankDepositError.DEPOSIT_LEDGER_UNBALANCED);
  });

  it('reversal swaps sides, keeps date/reference and is notes Voided', () => {
    const e = buildBankDepositEntries(deposit as any, lines as any, normals);
    const r = reverseEntries(e);
    expect(r).toHaveLength(e.length);
    r.forEach((row, i) => {
      expect(row.debit).toBe(e[i].credit);
      expect(row.credit).toBe(e[i].debit);
      expect(row.date).toBe(e[i].date);
      expect(row.transactionId).toBe(7);
      expect(row.note).toBe('Voided');
    });
    // Original + reversal nets every account to zero.
    const net: Record<number, number> = {};
    [...e, ...r].forEach((row) => {
      net[row.accountId!] =
        (net[row.accountId!] || 0) + toMilli(row.debit) - toMilli(row.credit);
    });
    Object.values(net).forEach((v) => expect(v).toBe(0));
  });
});

describe('A5 customer credits', () => {
  it('unapplied = amount - applied entries', () => {
    expect(
      unappliedMilli({
        amount: 350,
        entries: [{ invoiceId: 1, paymentAmount: 300 }],
      }),
    ).toBe(50000);
    expect(unappliedMilli({ amount: 200, entries: [] })).toBe(200000);
  });

  it('merges applications into existing lines', () => {
    const merged = mergeCreditEntries(
      [{ id: 11, invoiceId: 1, paymentAmount: 300, index: 1 }],
      [
        { invoiceId: 1, amount: 20 },
        { invoiceId: 2, amount: 30 },
      ],
      350,
    );
    expect(merged).toEqual([
      { id: 11, invoiceId: 1, paymentAmount: 320, index: 1 },
      { invoiceId: 2, paymentAmount: 30, index: 2 },
    ]);
  });

  it('rejects applying more than the unapplied amount or non-positive', () => {
    expect(
      codeOf(() =>
        mergeCreditEntries(
          [{ invoiceId: 1, paymentAmount: 300 }],
          [{ invoiceId: 2, amount: 50.01 }],
          350,
        ),
      ),
    ).toBe(BankDepositError.CREDIT_EXCEEDS_UNAPPLIED);
    expect(
      codeOf(() => mergeCreditEntries([], [{ invoiceId: 2, amount: 0 }], 10)),
    ).toBe(BankDepositError.CREDIT_AMOUNT_INVALID);
  });
});

describe('A5 payment received amount rules', () => {
  it('needs a positive amount when there are no invoice lines', () => {
    expect(codeOf(() => validatePaymentReceivedAmounts({ entries: [] }))).toBe(
      BankDepositError.PAYMENT_AMOUNT_REQUIRED,
    );
    expect(
      codeOf(() => validatePaymentReceivedAmounts({ amount: 0, entries: [] })),
    ).toBe(BankDepositError.PAYMENT_AMOUNT_REQUIRED);
    expect(
      codeOf(() =>
        validatePaymentReceivedAmounts({ amount: 200, entries: [] }),
      ),
    ).toBeNull();
  });

  it('rejects an amount below the applied total, allows overpayment', () => {
    const entries = [{ paymentAmount: 300 }];
    expect(
      codeOf(() => validatePaymentReceivedAmounts({ amount: 299.99, entries })),
    ).toBe(BankDepositError.PAYMENT_AMOUNT_LESS_THAN_APPLIED);
    expect(
      codeOf(() => validatePaymentReceivedAmounts({ amount: 350, entries })),
    ).toBeNull();
    // Engine default: amount omitted = applied total.
    expect(
      codeOf(() => validatePaymentReceivedAmounts({ entries })),
    ).toBeNull();
  });
});

describe('A5 deposited item guard', () => {
  const line = { accountId: 2, amount: 300 };
  it('allows edits that keep account and amount', () => {
    expect(
      depositedItemUnchanged(line, { depositAccountId: 2, localAmount: 300.0 }),
    ).toBe(true);
  });
  it('flags amount or account changes', () => {
    expect(
      depositedItemUnchanged(line, { depositAccountId: 2, localAmount: 299 }),
    ).toBe(false);
    expect(
      depositedItemUnchanged(line, { depositAccountId: 9, localAmount: 300 }),
    ).toBe(false);
  });
});

describe('A5 review fixes', () => {
  it('apply cannot exceed the invoice due (payment 350: 300 on INV-1, 50 free; INV-2 due 20)', () => {
    const existing = [{ invoiceId: 1, paymentAmount: 300 }];
    expect(
      codeOf(() =>
        mergeCreditEntries(existing, [{ invoiceId: 2, amount: 50 }], 350, {
          2: 20,
        }),
      ),
    ).toBe(BankDepositError.CREDIT_EXCEEDS_INVOICE_DUE);
    expect(
      codeOf(() =>
        mergeCreditEntries(
          existing,
          [
            { invoiceId: 2, amount: 15 },
            { invoiceId: 2, amount: 10 },
          ],
          350,
          { 2: 20 },
        ),
      ),
    ).toBe(BankDepositError.CREDIT_EXCEEDS_INVOICE_DUE);
    expect(
      mergeCreditEntries(existing, [{ invoiceId: 2, amount: 20 }], 350, {
        2: 20,
      }),
    ).toHaveLength(2);
  });

  it('a deposited item may not move after its deposit date', () => {
    const line = { accountId: 2, amount: 300 };
    expect(
      depositedItemUnchanged(
        line,
        { depositAccountId: 2, localAmount: 300, date: '2026-12-02' },
        '2026-12-01',
      ),
    ).toBe(false);
    expect(
      depositedItemUnchanged(
        line,
        { depositAccountId: 2, localAmount: 300, date: '2026-11-30' },
        new Date(2026, 11, 1),
      ),
    ).toBe(true);
    expect(isAfterDay('2026-12-01', '2026-12-01')).toBe(false);
  });
});

describe('A5 deposit line contacts (C3 review)', () => {
  it('accepts lines without a contact and lines on a known contact', () => {
    expect(
      codeOf(() => validateLineContacts([null, 4, undefined, 4], [4])),
    ).toBeNull();
  });

  it('rejects an unknown received-from contact with a 400', () => {
    let err: any;
    try {
      validateLineContacts([4, 99], [4]);
    } catch (e) {
      err = e;
    }
    expect(err?.errorType).toBe(BankDepositError.DEPOSIT_LINE_CONTACT_INVALID);
    expect(err?.payload).toEqual({ receivedFromId: 99 });
    expect(err?.status ?? err?.httpStatus).toBe(400);
  });
});

describe('A5 void reverses the stored ledger rows (C3 review)', () => {
  // A deposit posted before line contacts existed: its Undeposited Funds rows have no
  // contact, even though its lines name customers A (1) and B (2).
  const stored = [
    { id: 11, accountId: 10, contactId: null, debit: 33, credit: 0, index: 1 },
    { id: 12, accountId: 20, contactId: null, debit: 0, credit: 11, index: 3 },
    { id: 13, accountId: 20, contactId: null, debit: 0, credit: 22, index: 4 },
  ].map((r) => ({
    ...r,
    date: '2026-12-01',
    currencyCode: 'USD',
    exchangeRate: 1,
    referenceType: 'BankDeposit',
    referenceId: 5,
    transactionType: null,
    transactionNumber: 'D-1',
    referenceNumber: 'D-1',
    note: null,
    indexGroup: null,
    branchId: null,
    projectId: null,
    userId: 3,
    taxRateId: null,
    taxRate: null,
    basis: null,
    account: { accountNormal: r.accountId === 10 ? 'debit' : 'debit' },
  }));

  it('swaps sides row for row, keeping each stored contact (none here)', () => {
    const rev = reverseStoredRows(stored as any);
    expect(rev).toHaveLength(3);
    expect(rev.map((e) => [e.accountId, e.contactId ?? null])).toEqual([
      [10, null],
      [20, null],
      [20, null],
    ]);
    expect(rev.map((e) => [e.debit, e.credit])).toEqual([
      [0, 33],
      [11, 0],
      [22, 0],
    ]);
    expect(rev.every((e) => e.note === 'Voided' && !e.entryId)).toBe(true);
    expect(rev[0]).toMatchObject({
      transactionType: 'BankDeposit',
      transactionId: 5,
      userId: 3,
    });
    expect(sum(rev, 'debit')).toBe(sum(rev, 'credit'));
  });

  it('nets every contact and account to zero after the void', () => {
    const rev = reverseStoredRows(stored as any);
    const net = new Map<string, number>();
    const add = (k: string, d: number, c: number) =>
      net.set(k, (net.get(k) ?? 0) + toMilli(d) - toMilli(c));
    stored.forEach((r) =>
      add(`${r.accountId}:${r.contactId}`, r.debit, r.credit),
    );
    rev.forEach((e) =>
      add(`${e.accountId}:${e.contactId ?? null}`, e.debit, e.credit),
    );
    expect([...net.values()].every((v) => v === 0)).toBe(true);
  });

  it('keeps a stored contact when the rows have one', () => {
    const withContact = stored.map((r) =>
      r.id === 12 ? { ...r, contactId: 1 } : r,
    );
    const rev = reverseStoredRows(withContact as any);
    expect(rev[1].contactId).toBe(1);
    expect(rev[2].contactId ?? null).toBeNull();
  });
});
