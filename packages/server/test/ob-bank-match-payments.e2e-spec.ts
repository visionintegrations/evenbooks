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
