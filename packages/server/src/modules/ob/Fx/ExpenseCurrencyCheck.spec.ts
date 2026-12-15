import { FxRequestCheckService } from './FxRequestCheck.service';
import { FOREIGN_UNSUPPORTED_PREFIXES, matchFxRoute } from './fx-routes';
import { FxExpenseDtoSubscriber } from './FxExpenseDto.subscriber';

/**
 * Evenbooks M8-FX fx-3b: expenses and checks, and refund receipts.
 * - Expense currency: currency_code, else a foreign payment account's, else a
 *   foreign payee's, else home. Written back to the body.
 * - The payment account is home or the expense currency; a foreign payee is in
 *   the expense currency (CURRENCY_MISMATCH).
 * - Rate: home 1; foreign given, kept on edit, else resolved for payment_date.
 * - Refund receipts: the credit-note rate default plus a refund account check.
 */
const contacts = [
  { id: 1, currencyCode: 'USD' },
  { id: 2, currencyCode: 'EUR' },
  { id: 3, currencyCode: 'GBP' },
  { id: 4, currencyCode: null as any },
];
const accounts = [
  { id: 10, currencyCode: 'USD', accountType: 'bank' },
  { id: 20, currencyCode: 'EUR', accountType: 'bank' },
  { id: 30, currencyCode: 'GBP', accountType: 'credit-card' },
  // A GBP A/R account: never a valid refund account.
  { id: 40, currencyCode: 'GBP', accountType: 'accounts-receivable' },
];

const modelRows =
  (rows: Array<{ id: number; currencyCode: string | null }>) => () => ({
    query: () => {
      let byId: number | null = null;
      let ids: number[] = [];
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

/** Stored expenses for the edit cases (camelCased, as the tenant knex returns them). */
const stored: Record<number, any> = {
  500: {
    currencyCode: 'EUR',
    paymentDate: '2032-03-01',
    exchangeRate: '1.250000000',
  },
  501: {
    currencyCode: 'USD',
    paymentDate: '2032-03-01',
    exchangeRate: '1.000000000',
  },
};
const knex = () => (table: string) => {
  let id: number | null = null;
  const b: any = {
    where: (_c: string, v: number) => ((id = Number(v)), b),
    whereIn: () => b,
    first: async () =>
      table === 'expenses_transactions' && id !== null ? stored[id] : undefined,
    select: async () => [],
  };
  return b;
};

const resolved: unknown[] = [];
const check = (resolve?: () => Promise<string>) =>
  new FxRequestCheckService(
    {
      baseCurrency: async () => 'USD',
      resolve:
        resolve ??
        (async (c: string, d: unknown) => (
          resolved.push([c, d]), '1.120000000'
        )),
    } as any,
    {} as any,
    modelRows(contacts) as any,
    modelRows(accounts) as any,
    knex as any,
  );

const create = matchFxRoute('POST', '/api/expenses')!;
const edit = matchFxRoute('PUT', '/api/expenses/:id')!;
const obCreate = matchFxRoute('POST', '/api/ob/expenses')!;

beforeEach(() => {
  resolved.length = 0;
});

describe('M8-FX fx-3b: expense routes', () => {
  it('upstream and Evenbooks expense routes get the expense rule', () => {
    expect(create).toEqual({ kind: 'expense' });
    expect(edit).toEqual({ kind: 'expense', idParam: 'id' });
    expect(obCreate).toEqual({ kind: 'expense' });
    expect(matchFxRoute('PUT', 'ob/expenses/:id')).toEqual({
      kind: 'expense',
      idParam: 'id',
    });
    expect(FOREIGN_UNSUPPORTED_PREFIXES).not.toContain('ob/expenses');
  });

  it('other expense routes are not checked', () => {
    expect(matchFxRoute('POST', 'expenses/:id/publish')).toBeNull();
    expect(matchFxRoute('POST', 'expenses/bulk-delete')).toBeNull();
    expect(matchFxRoute('GET', 'ob/expenses/:id/purchase-orders')).toBeNull();
  });
});

describe('M8-FX fx-3b: expense currency and rate', () => {
  it('home account and payee: home currency at rate 1, a sent rate is ignored', async () => {
    const body: any = {
      paymentAccountId: 10,
      payeeId: 1,
      paymentDate: '2032-03-01',
      exchangeRate: 1.3,
    };
    await check().apply(create, body);
    expect(body).toMatchObject({ currencyCode: 'USD', exchangeRate: 1 });
    expect(resolved).toEqual([]);
  });

  it('a EUR payment account makes a EUR expense at the stored rate for the payment date', async () => {
    const body: any = {
      payment_account_id: 20,
      payment_date: '2032-03-05',
      categories: [],
    };
    await check().apply(create, body);
    expect(body).toMatchObject({ currency_code: 'EUR', exchange_rate: 1.12 });
    expect(resolved).toEqual([['EUR', '2032-03-05']]);
  });

  it('a EUR payee paid from a home account makes a EUR expense', async () => {
    const body: any = {
      paymentAccountId: 10,
      payeeId: 2,
      paymentDate: '2032-03-05',
    };
    await check().apply(create, body);
    expect(body).toMatchObject({ currencyCode: 'EUR', exchangeRate: 1.12 });
  });

  it('a payee without a currency counts as home', async () => {
    const body: any = { paymentAccountId: 20, payeeId: 4 };
    await check().apply(create, body);
    expect(body.currencyCode).toBe('EUR');
  });

  it('a given rate is validated and kept', async () => {
    const body: any = { paymentAccountId: 20, exchangeRate: '1.0987' };
    await check().apply(create, body);
    expect(body.exchangeRate).toBe(1.0987);
    expect(resolved).toEqual([]);
    await expect(
      check().apply(create, { paymentAccountId: 20, exchangeRate: '-2' }),
    ).rejects.toMatchObject({ errorType: 'INVALID_EXCHANGE_RATE' });
  });

  it('no stored rate: EXCHANGE_RATE_REQUIRED from the resolver', async () => {
    const required = async () => {
      throw Object.assign(new Error('none'), {
        errorType: 'EXCHANGE_RATE_REQUIRED',
      });
    };
    await expect(
      check(required).apply(create, { paymentAccountId: 20 }),
    ).rejects.toMatchObject({ errorType: 'EXCHANGE_RATE_REQUIRED' });
  });

  it('a GBP account on a EUR expense is refused', async () => {
    await expect(
      check().apply(create, { paymentAccountId: 30, currencyCode: 'EUR' }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: {
        field: 'payment_account_id',
        currencyCode: 'GBP',
        allowed: ['USD', 'EUR'],
      },
    });
  });

  it('a EUR account on a home-currency expense is refused', async () => {
    await expect(
      check().apply(create, { paymentAccountId: 20, currencyCode: 'usd' }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'payment_account_id', allowed: ['USD'] },
    });
  });

  it('a GBP payee on a EUR account is refused', async () => {
    await expect(
      check().apply(create, { paymentAccountId: 20, payeeId: 3 }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'payee_id', currencyCode: 'GBP' },
    });
  });

  it('a home payee may pay a foreign expense', async () => {
    const body: any = { paymentAccountId: 20, payeeId: 1 };
    await check().apply(create, body);
    expect(body.currencyCode).toBe('EUR');
  });

  it('a line account in another foreign currency is refused', async () => {
    await expect(
      check().apply(create, {
        paymentAccountId: 20,
        categories: [
          { index: 1, expenseAccountId: 10, amount: 5 },
          { index: 2, expenseAccountId: 30, amount: 5 },
        ],
      }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'categories', accountId: 30, currencyCode: 'GBP' },
    });
  });

  it('a foreign line account on a home-currency expense is refused', async () => {
    await expect(
      check().apply(obCreate, {
        paymentAccountId: 10,
        categories: [{ index: 1, expenseAccountId: 20, amount: 5 }],
      }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'categories', allowed: ['USD'] },
    });
  });

  it('line accounts in home or the expense currency are accepted', async () => {
    const body: any = {
      paymentAccountId: 20,
      categories: [
        { index: 1, expense_account_id: 10, amount: 5 },
        { index: 2, expense_account_id: 20, amount: 5 },
      ],
    };
    await check().apply(create, body);
    expect(body.currencyCode).toBe('EUR');
  });

  it('a checked field sent twice is refused', async () => {
    await expect(
      check().apply(create, {
        paymentAccountId: 20,
        payment_account_id: 10,
      }),
    ).rejects.toMatchObject({ errorType: 'AMBIGUOUS_FIELD' });
  });

  it('ob/expenses (checks with purchase order lines) gets the same rules', async () => {
    const body: any = { paymentAccountId: 20, purchaseOrderLines: [] };
    await check().apply(obCreate, body);
    expect(body).toMatchObject({ currencyCode: 'EUR', exchangeRate: 1.12 });
    await expect(
      check().apply(obCreate, { paymentAccountId: 30, payeeId: 2 }),
    ).rejects.toMatchObject({ errorType: 'CURRENCY_MISMATCH' });
  });
});

describe('M8-FX fx-3b: expense edits', () => {
  it('keeps the stored rate when currency and date are unchanged', async () => {
    const body: any = { paymentAccountId: 20, paymentDate: '2032-03-01' };
    await check().apply(edit, body, { id: '500' });
    expect(body.exchangeRate).toBe(1.25);
    expect(resolved).toEqual([]);
  });

  it('resolves again when the date changes', async () => {
    const body: any = { paymentAccountId: 20, paymentDate: '2032-04-01' };
    await check().apply(edit, body, { id: '500' });
    expect(body.exchangeRate).toBe(1.12);
  });

  it('resolves again when the currency changes', async () => {
    const body: any = { paymentAccountId: 30, paymentDate: '2032-03-01' };
    await check().apply(edit, body, { id: '500' });
    expect(body).toMatchObject({ currencyCode: 'GBP', exchangeRate: 1.12 });
  });
});

describe('M8-FX fx-3b: an edit without currency_code', () => {
  it('keeps the stored EUR currency and rate when only the memo changes (home account and payee)', async () => {
    const body: any = {
      paymentAccountId: 10,
      payeeId: 1,
      description: 'memo only',
    };
    await check().apply(edit, body, { id: '500' });
    expect(body).toMatchObject({ currencyCode: 'EUR', exchangeRate: 1.25 });
    expect(resolved).toEqual([]);
  });

  it('re-derives when the payee no longer fits the stored currency', async () => {
    const body: any = { paymentAccountId: 10, payeeId: 3 };
    await check().apply(edit, body, { id: '500' });
    expect(body.currencyCode).toBe('GBP');
  });

  it('a stored home expense moved to a EUR account becomes EUR', async () => {
    const body: any = { paymentAccountId: 20, paymentDate: '2032-03-01' };
    await check().apply(edit, body, { id: '501' });
    expect(body).toMatchObject({ currencyCode: 'EUR', exchangeRate: 1.12 });
  });

  it('a create never reads a stored expense', async () => {
    const body: any = { paymentAccountId: 10 };
    await check().apply(create, body, { id: '500' });
    expect(body.currencyCode).toBe('USD');
  });
});

describe('M8-FX fx-3b: request field shapes', () => {
  it('payment_date sent twice is refused', async () => {
    await expect(
      check().apply(create, {
        paymentAccountId: 20,
        paymentDate: '2032-03-01',
        payment_date: '2032-04-01',
      }),
    ).rejects.toMatchObject({ errorType: 'AMBIGUOUS_FIELD' });
  });

  it('an edit with payment_date sent twice is refused', async () => {
    await expect(
      check().apply(
        edit,
        {
          paymentAccountId: 20,
          exchangeRate: undefined,
          paymentDate: '2032-03-01',
          payment_date: '2032-03-01',
        },
        { id: '500' },
      ),
    ).rejects.toMatchObject({ errorType: 'AMBIGUOUS_FIELD' });
  });

  it.each([
    ['a list', [30]],
    ['a boolean', true],
    ['an object', { id: 30 }],
  ])('a line account id given as %s is refused', async (_l, value) => {
    await expect(
      check().apply(create, {
        paymentAccountId: 20,
        categories: [{ index: 1, expenseAccountId: value, amount: 5 }],
      }),
    ).rejects.toMatchObject({
      errorType: 'INVALID_ID_FIELD',
      payload: { field: 'expenseAccountId' },
    });
  });

  it('a dashed key is read like its snake_case and camelCase forms', async () => {
    await expect(
      check().apply(create, {
        paymentAccountId: 20,
        categories: [{ index: 1, 'expense-account-id': 30, amount: 5 }],
      }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'categories', accountId: 30 },
    });
  });
});

describe('M8-FX fx-3b: the saved expense DTO (any caller)', () => {
  const dto = (over: Record<string, unknown> = {}) => ({
    paymentAccountId: 10,
    paymentDate: '2032-03-01',
    categories: [{ index: 1, expenseAccountId: 10, amount: 5 }],
    ...over,
  });

  it('a home expense on home accounts passes', async () => {
    await expect(check().checkExpenseDto(dto())).resolves.toBeUndefined();
  });

  it('a EUR expense with a rate on EUR and home accounts passes', async () => {
    await expect(
      check().checkExpenseDto(
        dto({
          paymentAccountId: 20,
          currencyCode: 'EUR',
          exchangeRate: 1.2,
          categories: [
            { index: 1, expenseAccountId: 10, amount: 5 },
            { index: 2, expenseAccountId: 20, amount: 5 },
          ],
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it('a line added after the request check (purchase order line) in another currency is refused', async () => {
    await expect(
      check().checkExpenseDto(
        dto({
          paymentAccountId: 20,
          currencyCode: 'EUR',
          exchangeRate: 1.2,
          categories: [
            { index: 1, expenseAccountId: 10, amount: 5 },
            { index: 2, expenseAccountId: 30, amount: 5 },
          ],
        }),
      ),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'categories', accountId: 30, currencyCode: 'GBP' },
    });
  });

  it('a foreign line account on a home expense is refused', async () => {
    await expect(
      check().checkExpenseDto(
        dto({ categories: [{ index: 1, expenseAccountId: 20, amount: 5 }] }),
      ),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'categories', accountId: 20 },
    });
  });

  it('an import with a foreign payment account and no currency is refused with a clear message', async () => {
    await expect(
      check().checkExpenseDto(dto({ paymentAccountId: 20 })),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      message: expect.stringContaining('Send currency_code EUR'),
      payload: { field: 'payment_account_id', currencyCode: 'EUR' },
    });
  });

  it('a foreign expense without a rate is refused (never posts at 1)', async () => {
    await expect(
      check().checkExpenseDto(
        dto({ paymentAccountId: 20, currencyCode: 'EUR' }),
      ),
    ).rejects.toMatchObject({ errorType: 'EXCHANGE_RATE_REQUIRED' });
  });

  it('a payment account in another foreign currency is refused', async () => {
    await expect(
      check().checkExpenseDto(
        dto({ paymentAccountId: 30, currencyCode: 'EUR', exchangeRate: 1.2 }),
      ),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'payment_account_id', currencyCode: 'GBP' },
    });
  });
});

describe('M8-FX fx-3b: expense creating / editing subscriber', () => {
  it('checks the DTO the expense service saves, on create and on edit (imports included)', async () => {
    const sub = new FxExpenseDtoSubscriber(check());
    const foreign = {
      paymentAccountId: 20,
      categories: [{ index: 1, expenseAccountId: 10, amount: 5 }],
    };
    await expect(sub.onCreating({ expenseDTO: foreign })).rejects.toMatchObject(
      { errorType: 'CURRENCY_MISMATCH' },
    );
    await expect(sub.onEditing({ expenseDTO: foreign })).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
    });
  });
});

describe('M8-FX fx-3b: refund receipts', () => {
  const refund = matchFxRoute('POST', '/api/ob/refund-receipts')!;

  it('create gets the credit-note document rule; text edits and void are not matched', () => {
    expect(refund).toMatchObject({
      kind: 'document',
      contactKey: 'customerId',
      dateKey: 'creditNoteDate',
      table: 'credit_notes',
    });
    expect(matchFxRoute('PATCH', 'ob/refund-receipts/:id')).toBeNull();
    expect(matchFxRoute('POST', 'ob/refund-receipts/:id/void')).toBeNull();
  });

  it('a EUR customer gets the stored rate for the credit note date', async () => {
    const body: any = {
      customerId: 2,
      creditNoteDate: '2032-05-01',
      refundAccountId: 10,
      entries: [{ index: 1, itemId: 7, quantity: 1, rate: 100 }],
    };
    await check().apply(refund, body);
    expect(body.exchangeRate).toBe(1.12);
    expect(resolved).toEqual([['EUR', '2032-05-01']]);
  });

  it('a refund account in the customer currency is accepted', async () => {
    await expect(
      check().apply(refund, {
        customerId: 2,
        refundAccountId: 20,
        exchangeRate: 1.2,
      }),
    ).resolves.toBeUndefined();
  });

  it('a GBP refund account for a EUR customer is refused', async () => {
    await expect(
      check().apply(refund, { customerId: 2, refundAccountId: 30 }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'refund_account_id', currencyCode: 'GBP' },
    });
  });

  it('a refund account that is not bank, cash or credit card is left to the refund account check', async () => {
    // RefundReceiptsService refuses it with REFUND_ACCOUNT_INVALID; the
    // currency check must not answer first with CURRENCY_MISMATCH.
    await expect(
      check().apply(refund, {
        customerId: 2,
        refundAccountId: 40,
        exchangeRate: 1.2,
      }),
    ).resolves.toBeUndefined();
    expect((refund as any).payment).toEqual({
      accountKey: 'refundAccountId',
      refundAccount: true,
    });
  });

  it('a EUR refund account for a home customer is refused', async () => {
    await expect(
      check().apply(refund, { customerId: 1, refundAccountId: 20 }),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_MISMATCH',
      payload: { field: 'refund_account_id', allowed: ['USD'] },
    });
  });
});
