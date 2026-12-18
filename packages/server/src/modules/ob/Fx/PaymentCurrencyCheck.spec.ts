import { FxRequestCheckService } from './FxRequestCheck.service';
import { FOREIGN_UNSUPPORTED_PREFIXES, matchFxRoute } from './fx-routes';

/**
 * Evenbooks M8-FX slice 3: receive payment and pay bills.
 * - Only the contact's currency documents are accepted (CURRENCY_MISMATCH).
 * - The deposit / payment account is home or the contact's currency (CURRENCY_MISMATCH).
 * - The payment carries a rate (given, else the resolver default for the date).
 * And the R7 guard is lifted only on the converted flows.
 */
const contacts = [
  { id: 1, currencyCode: 'USD' },
  { id: 2, currencyCode: 'EUR' },
];
const accounts = [
  { id: 10, currencyCode: 'USD' },
  { id: 20, currencyCode: 'EUR' },
  { id: 30, currencyCode: 'GBP' },
];
const docs: Record<
  string,
  Array<{ id: number; currency_code: string | null }>
> = {
  sales_invoices: [
    { id: 100, currency_code: 'EUR' },
    { id: 101, currency_code: 'USD' },
    { id: 102, currency_code: null },
  ],
  bills: [
    { id: 200, currency_code: 'EUR' },
    { id: 201, currency_code: 'USD' },
  ],
};

const modelRows =
  (rows: Array<{ id: number; currencyCode: string }>) => () => ({
    query: () => {
      let ids: number[] = [];
      let byId: number | null = null;
      const b: any = {
        whereIn: (_c: string, v: number[]) => ((ids = v.map(Number)), b),
        findById: (id: number) => ((byId = Number(id)), b),
        select: () => b,
        then: (resolve: any) =>
          resolve(
            byId !== null
              ? rows.find((r) => r.id === byId)
              : rows.filter((r) => ids.includes(r.id)),
          ),
      };
      return b;
    },
  });

const knex = () => (table: string) => {
  let ids: number[] = [];
  const b: any = {
    whereIn: (_c: string, v: number[]) => ((ids = v.map(Number)), b),
    where: () => b,
    first: async () => undefined,
    select: async () => (docs[table] ?? []).filter((d) => ids.includes(d.id)),
  };
  return b;
};

const check = () =>
  new FxRequestCheckService(
    {
      baseCurrency: async () => 'USD',
      resolve: async () => '1.120000000',
    } as any,
    {} as any,
    modelRows(contacts) as any,
    modelRows(accounts) as any,
    knex as any,
  );

const receive = matchFxRoute('POST', '/api/payments-received')!;
const pay = matchFxRoute('POST', '/api/bill-payments')!;

describe('M8-FX slice 3: receive payment currency checks', () => {
  it('EUR customer, EUR invoice, home deposit account: accepted with the resolved rate', async () => {
    const body: any = {
      customerId: 2,
      paymentDate: '2026-12-01',
      depositAccountId: 10,
      entries: [{ invoiceId: 100, paymentAmount: 40 }],
    };
    await check().apply(receive, body);
    expect(body.exchangeRate).toBe(1.12);
  });

  it('a deposit account in the customer currency is accepted', async () => {
    await expect(
      check().apply(receive, {
        customer_id: 2,
        deposit_account_id: 20,
        exchange_rate: '1.12',
        entries: [{ invoice_id: 100, payment_amount: 40 }],
      }),
    ).resolves.toBeUndefined();
  });

  it('a GBP deposit account for a EUR customer is refused', async () => {
    await expect(
      check().apply(receive, {
        customerId: 2,
        depositAccountId: 30,
        entries: [{ invoiceId: 100, paymentAmount: 40 }],
      }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'deposit_account_id', currencyCode: 'GBP' },
    });
  });

  it('a USD invoice on a EUR customer payment is refused', async () => {
    await expect(
      check().apply(receive, {
        customerId: 2,
        depositAccountId: 10,
        entries: [{ invoiceId: 101, paymentAmount: 40 }],
      }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'entries', documentId: 101, currencyCode: 'USD' },
    });
  });

  it('home customer: home invoices (also without a currency) and home account only', async () => {
    const body: any = {
      customerId: 1,
      depositAccountId: 10,
      entries: [
        { invoiceId: 101, paymentAmount: 1 },
        { invoiceId: 102, paymentAmount: 1 },
      ],
    };
    await check().apply(receive, body);
    expect(body.exchangeRate).toBe(1);
    await expect(
      check().apply(receive, { customerId: 1, depositAccountId: 20 }),
    ).rejects.toMatchObject({ errorType: 'CURRENCY_MISMATCH' });
  });
});

describe('M8-FX slice 3: pay bills currency checks (mirror)', () => {
  it('EUR vendor, EUR bill, home or EUR payment account: accepted', async () => {
    const body: any = {
      vendorId: 2,
      paymentDate: '2026-12-01',
      paymentAccountId: 20,
      entries: [{ billId: 200, paymentAmount: 60 }],
    };
    await check().apply(pay, body);
    expect(body.exchangeRate).toBe(1.12);
  });

  it('a GBP payment account for a EUR vendor is refused', async () => {
    await expect(
      check().apply(pay, {
        vendorId: 2,
        paymentAccountId: 30,
        entries: [{ billId: 200, paymentAmount: 60 }],
      }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'payment_account_id' },
    });
  });

  it('a USD bill on a EUR vendor payment is refused', async () => {
    await expect(
      check().apply(pay, {
        vendorId: 2,
        paymentAccountId: 10,
        entries: [{ billId: 201, paymentAmount: 60 }],
      }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'entries', documentId: 201 },
    });
  });
});

describe('M8-FX slice 3: R7 guard lifted only on converted flows', () => {
  it('transfers and bank deposits are no longer refused at the request', () => {
    expect(FOREIGN_UNSUPPORTED_PREFIXES).not.toContain('ob/transfers');
    expect(FOREIGN_UNSUPPORTED_PREFIXES).not.toContain('ob/bank-deposits');
    expect(matchFxRoute('POST', '/api/ob/transfers')).toBeNull();
    expect(matchFxRoute('POST', '/api/ob/bank-deposits')).toBeNull();
  });

  it.each([
    'ob/customer-deposits',
    'ob/customer-deposit-allocations',
    'ob/bank-feed',
    'ob/credit-card-credits',
    'ob/sales-tax',
    'ob/expenses',
  ])('%s keeps refusing foreign currency', (prefix) => {
    expect(matchFxRoute('POST', `/api/${prefix}`)).toEqual({
      kind: 'foreign-unsupported',
    });
  });
});

describe('M8-FX slice 3: ob/receive-payment and ob/pay-bills get the payment rules', () => {
  const required = () =>
    new FxRequestCheckService(
      {
        baseCurrency: async () => 'USD',
        resolve: async () => {
          throw Object.assign(new Error('none'), {
            errorType: 'EXCHANGE_RATE_REQUIRED',
          });
        },
      } as any,
      {} as any,
      modelRows(contacts) as any,
      modelRows(accounts) as any,
      knex as any,
    );
  const receiveBundle = matchFxRoute('POST', '/api/ob/receive-payment')!;
  const payBundle = matchFxRoute('POST', '/api/ob/pay-bills')!;

  it('a foreign payment without a rate gets the resolver default for its date', async () => {
    const body: any = {
      customerId: 2,
      payment: {
        customerId: 2,
        paymentDate: '2026-12-01',
        depositAccountId: 10,
        entries: [{ invoiceId: 100, paymentAmount: 40 }],
      },
    };
    await check().apply(receiveBundle, body);
    expect(body.payment.exchangeRate).toBe(1.12);
    const bills: any = {
      payments: [
        {
          vendorId: 2,
          paymentAccountId: 20,
          entries: [{ billId: 200, paymentAmount: 1 }],
        },
        {
          vendorId: 1,
          paymentAccountId: 10,
          entries: [{ billId: 201, paymentAmount: 1 }],
        },
      ],
    };
    await check().apply(payBundle, bills);
    expect(bills.payments[0].exchangeRate).toBe(1.12);
    expect(bills.payments[1].exchangeRate).toBe(1);
  });

  it('no stored rate: EXCHANGE_RATE_REQUIRED, never posted at 1', async () => {
    await expect(
      required().apply(receiveBundle, {
        customerId: 2,
        payment: {
          customerId: 2,
          paymentDate: '2026-12-01',
          depositAccountId: 10,
        },
      }),
    ).rejects.toMatchObject({ errorType: 'EXCHANGE_RATE_REQUIRED' });
    await expect(
      required().apply(payBundle, {
        payments: [
          { vendorId: 2, paymentDate: '2026-12-01', paymentAccountId: 10 },
        ],
      }),
    ).rejects.toMatchObject({ errorType: 'EXCHANGE_RATE_REQUIRED' });
  });

  it('currency checks apply inside the bundle', async () => {
    await expect(
      check().apply(receiveBundle, {
        customerId: 2,
        payment: { customerId: 2, depositAccountId: 30, exchangeRate: 1.1 },
      }),
    ).rejects.toMatchObject({ errorType: 'CURRENCY_MISMATCH' });
    await expect(
      check().apply(payBundle, {
        payments: [
          {
            vendorId: 2,
            paymentAccountId: 10,
            exchangeRate: 1.1,
            entries: [{ billId: 201, paymentAmount: 1 }],
          },
        ],
      }),
    ).rejects.toMatchObject({ errorType: 'CURRENCY_MISMATCH' });
  });
});

describe('M8-FX slice 3: checked keys must be sent once', () => {
  it.each([
    [{ customerId: 2, customer_id: 1 }],
    [{ customerId: 2, depositAccountId: 10, deposit_account_id: 30 }],
    [{ customerId: 2, exchangeRate: 1.1, exchange_rate: 1 }],
    [{ customerId: 2, entries: [], Entries: [] }],
    [{ customerId: 2, entries: [{ invoiceId: 100, invoice_id: 101 }] }],
  ])('refuses a body with two aliases of one key (%#)', async (body) => {
    await expect(check().apply(receive, body)).rejects.toMatchObject({
      errorType: 'AMBIGUOUS_FIELD',
    });
  });

  it('refuses two aliases on a bill payment entry and on the bundle key', async () => {
    await expect(
      check().apply(pay, {
        vendorId: 2,
        entries: [{ billId: 200, bill_id: 201 }],
      }),
    ).rejects.toMatchObject({ errorType: 'AMBIGUOUS_FIELD' });
    await expect(
      check().apply(matchFxRoute('POST', '/api/ob/pay-bills')!, {
        payments: [],
        Payments: [],
      }),
    ).rejects.toMatchObject({ errorType: 'AMBIGUOUS_FIELD' });
  });
});
