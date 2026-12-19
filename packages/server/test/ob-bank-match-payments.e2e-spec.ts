import {
  api,
  cancelLock,
  createCustomer,
  createServiceItem,
  createVendor,
  errorType,
  today,
  trialBalance,
  uniq,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks C1: a payment recorded in the books is offered in Find match for the feed line it belongs to,
 * and matching only links the two. Runs the candidate and guard queries on a real database.
 */
const body = (res: any) => res.body?.data ?? res.body;
const pick = (o: any, camel: string) =>
  o?.[camel] ?? o?.[camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)];
const cents = (v: unknown) =>
  Math.round(Number((v as any)?.amount ?? v ?? 0) * 100);
const OK = [200, 201];

type PaymentType = 'BillPayment' | 'PaymentReceive';
interface Payment {
  id: number;
  type: PaymentType;
  /** Saves the payment again with some fields changed. */
  edit: (changes: {
    amount?: number;
    accountId?: number;
    date?: string;
    statement?: string;
  }) => Promise<any>;
}

const bankAccount = async (label: string) => {
  const res = await api().post('/accounts', {
    name: `${label} ${uniq()}`,
    accountType: 'bank',
  });
  expect(OK).toContain(res.status);
  return Number(body(res).id);
};

const balance = async (id: number) =>
  cents(body(await api().get(`/accounts/${id}`)).amount);

const legCount = async (p: Payment) => {
  const res = await api().get(
    `/reports/transactions-by-reference?referenceType=${p.type}&referenceId=${p.id}`,
  );
  expect(res.status).toBe(200);
  return res.body.transactions.length as number;
};

const customerPayment = async (
  accountId: number,
  amount: number,
): Promise<Payment> => {
  const customerId = await createCustomer('C1 Match Customer');
  const inv = await api().post('/sale-invoices', {
    customerId,
    invoiceDate: today,
    dueDate: today,
    invoiceNo: `C1M-${uniq()}`,
    delivered: true,
    branchId: 1,
    warehouseId: 1,
    entries: [
      {
        index: 1,
        itemId: await createServiceItem(500),
        quantity: 1,
        rate: 500,
      },
    ],
  });
  expect(inv.status).toBe(201);
  const number = `C1M-${uniq()}`;
  const dto = (c: Parameters<Payment['edit']>[0]) => ({
    customerId,
    paymentDate: c.date ?? today,
    depositAccountId: c.accountId ?? accountId,
    paymentReceiveNo: number,
    statement: c.statement ?? '',
    branchId: 1,
    entries: [
      {
        index: 1,
        invoiceId: Number(inv.body.id),
        paymentAmount: c.amount ?? amount,
      },
    ],
  });
  const res = await api().post('/payments-received', dto({}));
  expect(res.status).toBe(201);
  const id = Number(body(res).id);
  return {
    id,
    type: 'PaymentReceive',
    edit: async (c) => api().put(`/payments-received/${id}`, dto(c)),
  };
};

const billPayment = async (
  accountId: number,
  amount: number,
): Promise<Payment> => {
  const vendorId = await createVendor('C1 Match Vendor');
  const bill = await api().post('/bills', {
    vendorId,
    billDate: today,
    dueDate: today,
    billNumber: `C1M-${uniq()}`,
    open: true,
    branchId: 1,
    warehouseId: 1,
    entries: [
      {
        index: 1,
        itemId: await createServiceItem(500),
        quantity: 1,
        rate: 500,
      },
    ],
  });
  expect(bill.status).toBe(201);
  const number = `C1M-${uniq()}`;
  const dto = (c: Parameters<Payment['edit']>[0]) => ({
    vendorId,
    paymentDate: c.date ?? today,
    paymentAccountId: c.accountId ?? accountId,
    paymentNumber: number,
    statement: c.statement ?? '',
    branchId: 1,
    entries: [
      {
        index: 1,
        billId: Number(bill.body.id),
        paymentAmount: c.amount ?? amount,
      },
    ],
  });
  const res = await api().post('/bill-payments', dto({}));
  expect(res.status).toBe(201);
  const id = Number(body(res).id);
  return {
    id,
    type: 'BillPayment',
    edit: async (c) => api().put(`/bill-payments/${id}`, dto(c)),
  };
};

const ofx = (amount: string, name: string) =>
  'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD\n<BANKTRANLIST>\n' +
  `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${today.replace(/-/g, '')}<TRNAMT>${amount}<FITID>C1M-${uniq()}<NAME>${name}</STMTTRN>\n` +
  '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';

/** Imports one line into For review and returns its id. */
const importLine = async (accountId: number, amount: string) => {
  const name = `C1M ${uniq()}`;
  const res = await api().post('/ob/bank-feed/imports', {
    accountId,
    content: ofx(amount, name),
  });
  expect(OK).toContain(res.status);
  const listed = await api().get(
    `/ob/bank-feed/transactions?account_id=${accountId}&status=review`,
  );
  const line = body(listed).transactions.find(
    (l: any) => l.description === name,
  );
  expect(line).toBeDefined();
  return Number(line.id);
};

/** The recorded payments Find match offers for a line, as `Type:id`. */
const offered = async (lineId: number, group?: 'perfect' | 'possible') => {
  const res = await api().get(`/ob/bank-feed/transactions/${lineId}/matches`);
  expect(res.status).toBe(200);
  const rows = [
    ...(group === 'possible' ? [] : pick(body(res), 'perfectMatches')),
    ...(group === 'perfect' ? [] : pick(body(res), 'possibleMatches')),
  ];
  return rows
    .map((r) => `${pick(r, 'transactionType')}:${pick(r, 'transactionId')}`)
    .filter((k) => /^(BillPayment|PaymentReceive):/.test(k))
    .sort();
};
const key = (p: Payment) => `${p.type}:${p.id}`;

const match = (lineId: number, p: Payment) =>
  api().post(`/ob/bank-feed/transactions/${lineId}/match`, {
    matches: [{ referenceType: p.type, referenceId: p.id }],
  });

describe('Evenbooks C1 match a recorded payment (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
  });

  it('offers each type for its own account and direction only', async () => {
    const bankId = await bankAccount('C1M Checking');
    const otherId = await bankAccount('C1M Other');
    const received = await customerPayment(bankId, 120);
    const paid = await billPayment(bankId, 75);
    const receivedElsewhere = await customerPayment(otherId, 120);
    const paidElsewhere = await billPayment(otherId, 75);

    const moneyIn = await importLine(bankId, '120.00');
    const moneyOut = await importLine(bankId, '-75.00');
    expect(await offered(moneyIn)).toEqual([key(received)]);
    expect(await offered(moneyIn, 'perfect')).toEqual([key(received)]);
    expect(await offered(moneyOut)).toEqual([key(paid)]);
    expect(await offered(moneyOut, 'perfect')).toEqual([key(paid)]);

    // Another amount is still offered, as a possible match.
    const outOther = await importLine(otherId, '-10.00');
    expect(await offered(outOther, 'perfect')).toEqual([]);
    expect(await offered(outOther, 'possible')).toEqual([key(paidElsewhere)]);

    // The server refuses them too, not just the list.
    for (const [line, p] of [
      [moneyIn, receivedElsewhere],
      [moneyOut, paidElsewhere],
      [moneyOut, received],
      [moneyIn, paid],
    ] as const) {
      const res = await match(line, p);
      expect(res.status).toBe(400);
    }
    expect(await offered(moneyIn)).toEqual([key(received)]);
    expect(await offered(moneyOut)).toEqual([key(paid)]);
  });

  it.each([
    ['PaymentReceive', customerPayment, '/payments-received', '60.00'],
    ['BillPayment', billPayment, '/bill-payments', '-60.00'],
  ] as const)(
    'does not offer or match a voided %s',
    async (_type, create, route, amount) => {
      const bankId = await bankAccount('C1M Void');
      const payment = await create(bankId, 60);
      const lineId = await importLine(bankId, amount);
      expect(await offered(lineId)).toEqual([key(payment)]);

      const voided = await api().post(`${route}/${payment.id}/void`, {
        reason: 'C1M',
      });
      expect(OK).toContain(voided.status);
      expect(await offered(lineId)).toEqual([]);
      expect((await match(lineId, payment)).status).toBe(400);
    },
  );

  it('does not offer a payment held in Undeposited Funds, before or after its deposit', async () => {
    const bankId = await bankAccount('C1M Deposit');
    const ufId = Number(body(await api().get('/ob/undeposited-funds')).id);
    const held = await customerPayment(ufId, 45);
    const lineId = await importLine(bankId, '45.00');
    const ufLineId = await importLine(ufId, '45.00');
    expect(await offered(lineId)).toEqual([]);
    expect(await offered(ufLineId)).toEqual([]);
    expect((await match(ufLineId, held)).status).toBe(400);

    const deposit = await api().post('/ob/bank-deposits', {
      depositAccountId: bankId,
      depositDate: today,
      items: [{ type: 'payment_received', id: held.id }],
    });
    expect(OK).toContain(deposit.status);
    expect(await offered(lineId)).toEqual([]);
    expect(await offered(ufLineId)).toEqual([]);
    expect((await match(lineId, held)).status).toBe(400);
  });

  it.each([
    ['PaymentReceive', customerPayment, '80.00', 8000],
    ['BillPayment', billPayment, '-80.00', -8000],
  ] as const)(
    'matches a %s once, posts nothing, and keeps its amount, account and date',
    async (_type, create, amount, bankCents) => {
      const bankId = await bankAccount('C1M Match');
      const otherId = await bankAccount('C1M Move');
      const payment = await create(bankId, 80);
      const lineId = await importLine(bankId, amount);
      const secondId = await importLine(bankId, amount);
      const legs = await legCount(payment);
      const tb = await trialBalance();
      expect(legs).toBeGreaterThanOrEqual(2);
      expect(await balance(bankId)).toBe(bankCents);

      expect(OK).toContain((await match(lineId, payment)).status);
      expect(await legCount(payment)).toBe(legs);
      expect(await balance(bankId)).toBe(bankCents);
      expect(await trialBalance()).toEqual(tb);

      // Taken: not offered to the second line, and refused when sent anyway.
      expect(await offered(secondId)).toEqual([]);
      const again = await match(secondId, payment);
      expect(again.status).toBe(400);
      expect(errorType(again)).toBe('BANK_FEED_MATCH_ALREADY_MATCHED');

      for (const change of [
        { amount: 90 },
        { accountId: otherId },
        { date: '2020-01-15' },
      ]) {
        const edited = await payment.edit(change);
        expect(edited.status).toBe(400);
        expect(errorType(edited)).toBe('DOCUMENT_MATCHED_TO_BANK');
      }
      expect(await balance(bankId)).toBe(bankCents);
      expect(await legCount(payment)).toBe(legs);
      expect(OK).toContain((await payment.edit({ statement: 'Memo' })).status);

      // Undo only unlinks a payment the user recorded: still posted, free to match and edit again.
      const undo = await api().post(
        `/ob/bank-feed/transactions/${lineId}/undo`,
        {},
      );
      expect(OK).toContain(undo.status);
      expect(await balance(bankId)).toBe(bankCents);
      expect(await offered(secondId)).toEqual([key(payment)]);
      expect(OK).toContain((await payment.edit({ amount: 90 })).status);
    },
  );
});

/** An expense paid from a bank account. */
const createExpense = async (accountId: number, amount: number) => {
  const category = await api().post('/accounts', {
    name: `C1M Cost ${uniq()}`,
    accountType: 'expense',
  });
  expect(OK).toContain(category.status);
  const dto = (c: {
    amount?: number;
    accountId?: number;
    date?: string;
    description?: string;
  }) => ({
    referenceNo: 'C1M',
    description: c.description ?? '',
    paymentDate: c.date ?? today,
    paymentAccountId: c.accountId ?? accountId,
    exchangeRate: 1,
    publish: true,
    branchId: 1,
    categories: [
      {
        index: 1,
        expenseAccountId: Number(body(category).id),
        amount: c.amount ?? amount,
      },
    ],
  });
  const res = await api().post('/expenses', dto({}));
  expect(res.status).toBe(201);
  const id = Number(body(res).id);
  return {
    id,
    type: 'Expense' as const,
    edit: async (c: Parameters<typeof dto>[0]) =>
      api().put(`/expenses/${id}`, dto(c)),
  };
};

type Matchable = { id: number; type: string };

/** The engine's match endpoint, which takes several bank lines at once. */
const matchLines = (lineIds: number[], p: Matchable, type = p.type) =>
  api().post('/banking/matching/match', {
    uncategorizedTransactions: lineIds,
    matchedTransactions: [{ referenceType: type, referenceId: p.id }],
  });

/** Ids of an account's lines in one bank-feed tab. */
const linesIn = async (accountId: number, status: 'review' | 'categorized') => {
  const res = await api().get(
    `/ob/bank-feed/transactions?account_id=${accountId}&status=${status}`,
  );
  expect(res.status).toBe(200);
  return body(res)
    .transactions.map((l: any) => Number(l.id))
    .sort((a: number, b: number) => a - b);
};

const reviewCount = async (accountId: number) =>
  Number(
    pick(
      body(await api().get(`/accounts/${accountId}`)),
      'uncategorizedTransactions',
    ),
  );

const KINDS = [
  ['PaymentReceive', customerPayment, 1],
  ['BillPayment', billPayment, -1],
  ['Expense', createExpense, -1],
] as const;

describe('Evenbooks C1 one record, one match (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
  });

  it.each(KINDS)(
    'releases every line of a group when one is unmatched, and keeps the %s',
    async (type, create, sign) => {
      for (const release of ['unmatch', 'undo'] as const) {
        const bankId = await bankAccount('C1M Group');
        const record = await create(bankId, 100);
        const first = await importLine(bankId, (60 * sign).toFixed(2));
        const second = await importLine(bankId, (40 * sign).toFixed(2));
        // A match of its own on the same account is not part of the group.
        const other = await create(bankId, 25);
        const otherLine = await importLine(bankId, (25 * sign).toFixed(2));
        expect(OK).toContain((await matchLines([otherLine], other)).status);

        const tb = await trialBalance();
        expect(OK).toContain(
          (await matchLines([first, second], record)).status,
        );
        expect(await linesIn(bankId, 'review')).toEqual([]);
        expect(await reviewCount(bankId)).toBe(0);

        const res =
          release === 'unmatch'
            ? await api().patch(`/banking/matching/unmatch/${first}`, {})
            : await api().post(`/ob/bank-feed/transactions/${first}/undo`, {});
        expect(OK).toContain(res.status);
        expect(await linesIn(bankId, 'review')).toEqual([first, second]);
        expect(await linesIn(bankId, 'categorized')).toEqual([otherLine]);
        expect(await reviewCount(bankId)).toBe(2);

        // The record was there before the match: still posted, and free to match again.
        expect(await balance(bankId)).toBe(12500 * sign);
        expect(await trialBalance()).toEqual(tb);
        expect(
          await legCount({ id: record.id, type } as unknown as Payment),
        ).toBeGreaterThanOrEqual(2);
        expect(OK).toContain(
          (await matchLines([first, second], record)).status,
        );
      }
    },
  );

  it('matches an expense once, whatever the spelling of its type', async () => {
    const bankId = await bankAccount('C1M Once');
    const expense = await createExpense(bankId, 30);
    const first = await importLine(bankId, '-30.00');
    const second = await importLine(bankId, '-30.00');
    expect(OK).toContain(
      (await matchLines([first], expense, 'expense ')).status,
    );
    for (const type of ['Expense', 'expense', 'Expense ']) {
      const again = await matchLines([second], expense, type);
      expect(again.status).toBe(400);
      expect(errorType(again)).toBe('BANK_FEED_MATCH_ALREADY_MATCHED');
    }
    expect(await linesIn(bankId, 'review')).toEqual([second]);
  });

  it.each(KINDS)(
    'lets one of two simultaneous matches of the same %s through',
    async (_type, create, sign) => {
      const bankId = await bankAccount('C1M Race');
      for (let round = 0; round < 4; round += 1) {
        const record = await create(bankId, 30);
        const lines = [
          await importLine(bankId, (30 * sign).toFixed(2)),
          await importLine(bankId, (30 * sign).toFixed(2)),
        ];
        const results = await Promise.all(
          lines.map((id) => matchLines([id], record)),
        );
        expect(results.filter((r) => OK.includes(r.status))).toHaveLength(1);
        const refused = results.find((r) => !OK.includes(r.status));
        expect(refused.status).toBe(400);
        expect(errorType(refused)).toBe('BANK_FEED_MATCH_ALREADY_MATCHED');
        expect(await linesIn(bankId, 'review')).toHaveLength(round + 1);
      }
    },
  );

  it('keeps the amount, account and date of a matched expense', async () => {
    const bankId = await bankAccount('C1M Expense');
    const otherId = await bankAccount('C1M Expense Move');
    const expense = await createExpense(bankId, 33.33);
    const lineId = await importLine(bankId, '-33.33');
    expect(OK).toContain((await matchLines([lineId], expense)).status);
    const tb = await trialBalance();

    for (const change of [
      { amount: 40 },
      { accountId: otherId },
      { date: '2020-01-15' },
    ]) {
      const edited = await expense.edit(change);
      expect(edited.status).toBe(400);
      expect(errorType(edited)).toBe('DOCUMENT_MATCHED_TO_BANK');
    }
    expect(await balance(bankId)).toBe(-3333);
    expect(await trialBalance()).toEqual(tb);
    expect(OK).toContain((await expense.edit({ description: 'Memo' })).status);

    const undo = await api().patch(`/banking/matching/unmatch/${lineId}`, {});
    expect(OK).toContain(undo.status);
    expect(OK).toContain((await expense.edit({ amount: 40 })).status);
    expect(await balance(bankId)).toBe(-4000);
  });

  it('refuses a match that is one cent off', async () => {
    const bankId = await bankAccount('C1M Cent');
    const expense = await createExpense(bankId, 8.1);
    const off = await importLine(bankId, '-8.11');
    const res = await matchLines([off], expense);
    expect(res.status).toBe(400);
    expect(errorType(res)).toBe('TOTAL_MATCHING_TRANSACTIONS_INVALID');
    const exact = [
      await importLine(bankId, '-5.40'),
      await importLine(bankId, '-2.70'),
    ];
    expect(OK).toContain((await matchLines(exact, expense)).status);
  });
});

/** Everything Find match offers for a line, as `Type:id` of the record. */
const offeredRecords = async (lineId: number) => {
  const res = await api().get(`/ob/bank-feed/transactions/${lineId}/matches`);
  expect(res.status).toBe(200);
  return [
    ...pick(body(res), 'perfectMatches'),
    ...pick(body(res), 'possibleMatches'),
  ].map(
    (r) =>
      `${pick(r, 'referenceType') ?? pick(r, 'transactionType')}:${pick(r, 'transactionId')}`,
  );
};

describe('Evenbooks C1 an expense matches on its own account (e2e)', () => {
  it('offers and matches only expenses paid from the account of the line', async () => {
    const bankId = await bankAccount('C1M Own');
    const otherId = await bankAccount('C1M Elsewhere');
    const own = await createExpense(bankId, 55);
    const elsewhere = await createExpense(otherId, 55);
    const lineId = await importLine(bankId, '-55.00');
    const otherLine = await importLine(otherId, '-55.00');

    const expenses = async (id: number) =>
      (await offeredRecords(id)).filter((k) => k.startsWith('Expense:'));
    expect(await expenses(lineId)).toEqual([`Expense:${own.id}`]);
    expect(await expenses(otherLine)).toEqual([`Expense:${elsewhere.id}`]);

    for (const res of [
      await match(lineId, elsewhere as any),
      await matchLines([lineId], elsewhere),
    ]) {
      expect(res.status).toBe(400);
      expect(errorType(res)).toBe('BANK_FEED_MATCH_ACCOUNT_MISMATCH');
    }
    expect(await linesIn(bankId, 'review')).toEqual([lineId]);
    expect(OK).toContain((await match(lineId, own as any)).status);
    expect(OK).toContain((await match(otherLine, elsewhere as any)).status);
  });

  it('refuses an expense for a group with a line of another account', async () => {
    const bankId = await bankAccount('C1M Mixed A');
    const otherId = await bankAccount('C1M Mixed B');
    const expense = await createExpense(bankId, 100);
    const lines = [
      await importLine(bankId, '-60.00'),
      await importLine(otherId, '-40.00'),
    ];
    const res = await matchLines(lines, expense);
    expect(res.status).toBe(400);
    expect(errorType(res)).toBe('BANK_FEED_MATCH_ACCOUNT_MISMATCH');
    expect(await linesIn(bankId, 'review')).toEqual([lines[0]]);
  });
});

describe('Evenbooks C1 match types are stored in one spelling (e2e)', () => {
  it.each([
    ['sale_invoice', 'SaleInvoice', 'PaymentReceive', '500.00', 50000],
    ['bill', 'Bill', 'BillPayment', '-500.00', -50000],
  ] as const)(
    'unmatching a line matched as %s voids the payment the match created',
    async (spelled, type, paymentType, amount, bankCents) => {
      const bankId = await bankAccount('C1M Spelling');
      const invoice = type === 'SaleInvoice';
      const res = await api().post(invoice ? '/sale-invoices' : '/bills', {
        ...(invoice
          ? {
              customerId: await createCustomer('C1 Match Customer'),
              invoiceDate: today,
              invoiceNo: `C1M-${uniq()}`,
              delivered: true,
            }
          : {
              vendorId: await createVendor('C1 Match Vendor'),
              billDate: today,
              billNumber: `C1M-${uniq()}`,
              open: true,
            }),
        dueDate: today,
        branchId: 1,
        warehouseId: 1,
        entries: [
          {
            index: 1,
            itemId: await createServiceItem(500),
            quantity: 1,
            rate: 500,
          },
        ],
      });
      expect(res.status).toBe(201);
      const id = Number(body(res).id);
      const lineId = await importLine(bankId, amount);

      expect(OK).toContain(
        (await match(lineId, { id, type: spelled } as any)).status,
      );
      expect(await balance(bankId)).toBe(bankCents);
      const listed = await api().get(
        `/ob/bank-feed/transactions?account_id=${bankId}&status=categorized`,
      );
      const { result } = body(listed).transactions[0];
      expect(
        result.matches.map((m: any) => pick(m, 'referenceType')).sort(),
      ).toEqual([type, paymentType].sort());

      const undo = await api().post(
        `/ob/bank-feed/transactions/${lineId}/undo`,
        {},
      );
      expect(OK).toContain(undo.status);
      expect(await balance(bankId)).toBe(0);
      // The void posts a reversal, so both totals grow by the same amount.
      const tb = await trialBalance();
      expect(tb.debit).toBe(tb.credit);
    },
  );
});

/** Money put into a bank account by the owner, recorded as a bank transaction. */
const createContribution = async (
  accountId: number,
  amount: number,
): Promise<Matchable> => {
  const res = await api().post('/banking/transactions', {
    date: today,
    transactionNumber: `C1M-${uniq()}`,
    referenceNo: 'C1M',
    transactionType: 'owner_contribution',
    description: 'C1M',
    amount,
    creditAccountId: 1014,
    cashflowAccountId: accountId,
    publish: true,
    branchId: 1,
  });
  expect(res.status).toBe(201);
  return { id: Number(body(res).id), type: 'CashflowTransaction' };
};

describe('Evenbooks C1 a bank transaction matches once (e2e)', () => {
  it('is offered under the type the match takes, and not once matched', async () => {
    const bankId = await bankAccount('C1M Cashflow');
    const record = await createContribution(bankId, 35);
    const first = await importLine(bankId, '35.00');
    const second = await importLine(bankId, '35.00');
    const recordKey = `CashflowTransaction:${record.id}`;
    expect(await offeredRecords(first)).toContain(recordKey);

    expect(OK).toContain((await match(first, record as any)).status);
    expect(await offeredRecords(second)).not.toContain(recordKey);
    const again = await match(second, record as any);
    expect(again.status).toBe(400);
    expect(errorType(again)).toBe('BANK_FEED_MATCH_ALREADY_MATCHED');
    expect(await balance(bankId)).toBe(3500);

    const undo = await api().post(
      `/ob/bank-feed/transactions/${first}/undo`,
      {},
    );
    expect(OK).toContain(undo.status);
    expect(await offeredRecords(second)).toContain(recordKey);
    expect(await balance(bankId)).toBe(3500);
  });

  it('lets one of two simultaneous matches through', async () => {
    const bankId = await bankAccount('C1M Cashflow Race');
    for (let round = 0; round < 4; round += 1) {
      const record = await createContribution(bankId, 30);
      const lines = [
        await importLine(bankId, '30.00'),
        await importLine(bankId, '30.00'),
      ];
      const results = await Promise.all(
        lines.map((id) => matchLines([id], record)),
      );
      expect(results.filter((r) => OK.includes(r.status))).toHaveLength(1);
      const refused = results.find((r) => !OK.includes(r.status));
      expect(refused.status).toBe(400);
      expect(errorType(refused)).toBe('BANK_FEED_MATCH_ALREADY_MATCHED');
      expect(await linesIn(bankId, 'review')).toHaveLength(round + 1);
    }
  });

  it('offers and matches a transfer once on each of its two accounts', async () => {
    const fromId = await bankAccount('C1M From');
    const toId = await bankAccount('C1M To');
    const res = await api().post('/banking/transactions', {
      date: today,
      transactionNumber: `C1M-${uniq()}`,
      transactionType: 'transfer_to_account',
      description: 'C1M',
      amount: 70,
      creditAccountId: toId,
      cashflowAccountId: fromId,
      publish: true,
      branchId: 1,
    });
    expect(res.status).toBe(201);
    const transfer: Matchable = {
      id: Number(body(res).id),
      type: 'CashflowTransaction',
    };
    const transferKey = `CashflowTransaction:${transfer.id}`;
    const elsewhere = await importLine(await bankAccount('C1M Third'), '70.00');
    const out = [
      await importLine(fromId, '-70.00'),
      await importLine(fromId, '-70.00'),
    ];
    const into = [
      await importLine(toId, '70.00'),
      await importLine(toId, '70.00'),
    ];
    const wrongWay = await importLine(toId, '-70.00');
    expect(await offeredRecords(out[0])).toContain(transferKey);
    expect(await offeredRecords(into[0])).toContain(transferKey);
    expect(await offeredRecords(elsewhere)).not.toContain(transferKey);

    const refused = async (lines: number[], code?: string) => {
      const r = await matchLines(lines, transfer);
      expect(r.status).toBe(400);
      if (code) expect(errorType(r)).toBe(code);
    };
    await refused([elsewhere], 'BANK_FEED_MATCH_ACCOUNT_MISMATCH');
    await refused([out[0], into[0]], 'BANK_FEED_MATCH_ACCOUNT_MISMATCH');
    await refused([wrongWay]);

    const tb = await trialBalance();
    expect(OK).toContain((await matchLines([out[0]], transfer)).status);
    expect(await offeredRecords(out[1])).not.toContain(transferKey);
    expect(await offeredRecords(into[0])).toContain(transferKey);
    await refused([out[1]], 'BANK_FEED_MATCH_ALREADY_MATCHED');

    expect(OK).toContain((await matchLines([into[0]], transfer)).status);
    await refused([into[1]], 'BANK_FEED_MATCH_ALREADY_MATCHED');

    // Undoing one side leaves the other account's match and the transfer alone.
    const undo = await api().post(
      `/ob/bank-feed/transactions/${out[0]}/undo`,
      {},
    );
    expect(OK).toContain(undo.status);
    expect(await linesIn(fromId, 'review')).toEqual(out);
    expect(await linesIn(toId, 'categorized')).toEqual([into[0]]);
    expect(await offeredRecords(out[1])).toContain(transferKey);
    expect(await balance(fromId)).toBe(-7000);
    expect(await balance(toId)).toBe(7000);
    expect(await trialBalance()).toEqual(tb);
  });

  it('refuses a match that is one cent off', async () => {
    const bankId = await bankAccount('C1M Cashflow Cent');
    const record = await createContribution(bankId, 35);
    const res = await matchLines([await importLine(bankId, '35.01')], record);
    expect(res.status).toBe(400);
  });
});
