import { FxRequestCheckService } from './FxRequestCheck.service';
import {
  collectReferencedIds,
  FOREIGN_UNSUPPORTED_PREFIXES,
  matchFxRoute,
} from './fx-routes';

const modelRows =
  (rows: Array<{ id: number; currencyCode: string | null }>) => () => ({
    query: () => {
      let ids: number[] = [];
      let byId: number | null = null;
      const b: any = {
        whereIn: (_c: string, v: number[]) => ((ids = v), b),
        findById: (id: number) => ((byId = id), b),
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

const check = (resolved = '1.100000000', docs: Record<string, any> = {}) =>
  new FxRequestCheckService(
    { baseCurrency: async () => 'USD', resolve: async () => resolved } as any,
    {} as any,
    modelRows([
      { id: 1, currencyCode: 'USD' },
      { id: 2, currencyCode: 'EUR' },
    ]) as any,
    modelRows([
      { id: 10, currencyCode: 'USD' },
      { id: 20, currencyCode: 'EUR' },
    ]) as any,
    (() => (table: string) => ({
      where: (_c: string, id: number) => ({
        first: async () => docs[`${table}:${id}`],
      }),
    })) as any,
  );

describe('Foreign-currency guard on Evenbooks flows (R7)', () => {
  it.each(FOREIGN_UNSUPPORTED_PREFIXES)(
    '%s rejects a foreign account or contact',
    async (prefix) => {
      const rule = matchFxRoute('POST', `/api/${prefix}`);
      expect(rule).toEqual({ kind: 'foreign-unsupported' });
      await expect(
        check().apply(rule!, { depositAccountId: 20 }),
      ).rejects.toMatchObject({
        errorType: 'FOREIGN_CURRENCY_NOT_SUPPORTED',
      });
      await expect(
        check().apply(rule!, { lines: [{ customer_id: 2 }] }),
      ).rejects.toMatchObject({
        errorType: 'FOREIGN_CURRENCY_NOT_SUPPORTED',
      });
      await expect(
        check().apply(rule!, { fromAccountId: 10, customerId: 1 }),
      ).resolves.toBeUndefined();
    },
  );

  it('ignores reads', () => {
    expect(matchFxRoute('GET', '/api/ob/transfers')).toBeNull();
  });

  it('collects ids in camelCase and snake_case, nested', () => {
    expect(
      collectReferencedIds({
        to_account_id: '20',
        lines: [{ accountId: 5, payeeId: 3 }],
      }),
    ).toEqual({ accountIds: [20, 5], contactIds: [3] });
  });
});

describe('Document rate defaulting (R5 wiring)', () => {
  it('fills the stored rate on a foreign invoice without one', async () => {
    const rule = matchFxRoute('POST', '/api/sale-invoices')!;
    const body = { customerId: 2, invoiceDate: '2026-01-15' };
    await check().apply(rule, body);
    expect(body).toMatchObject({ exchangeRate: 1.1 });
  });

  it('keeps a rate the user entered, validated', async () => {
    const rule = matchFxRoute('PUT', '/api/bills/:id')!;
    const body = { vendor_id: 2, exchange_rate: '1.2345' };
    await check().apply(rule, body);
    expect(body).toEqual({ vendor_id: 2, exchange_rate: 1.2345 });
    await expect(
      check().apply(rule, { vendorId: 2, exchangeRate: '1.1234567891' }),
    ).rejects.toMatchObject({ errorType: 'INVALID_EXCHANGE_RATE' });
  });

  it('forces rate 1 on a home-currency document', async () => {
    const body = { customerId: 1, exchangeRate: 1.3 };
    await check().apply(matchFxRoute('POST', 'payments-received')!, body);
    expect(body.exchangeRate).toBe(1);
  });
});

describe('Document rate on edit (R5)', () => {
  const stored = {
    'sales_invoices:7': {
      customer_id: 2,
      invoice_date: '2026-01-15',
      exchange_rate: '1.234500000',
    },
  };
  const rule = matchFxRoute('PUT', '/api/sale-invoices/:id')!;

  it('an edit without a rate keeps the stored rate', async () => {
    const body: any = { customerId: 2, invoiceDate: '2026-01-15' };
    await check('1.1', stored).apply(rule, body, { id: '7' });
    expect(body.exchangeRate).toBe(1.2345);
  });

  it('an edit without a rate or a date keeps the stored rate', async () => {
    const body: any = { customerId: 2 };
    await check('1.1', stored).apply(rule, body, { id: '7' });
    expect(body.exchangeRate).toBe(1.2345);
  });

  it('a changed date resolves the rate again', async () => {
    const body: any = { customerId: 2, invoiceDate: '2026-02-01' };
    await check('1.1', stored).apply(rule, body, { id: '7' });
    expect(body.exchangeRate).toBe(1.1);
  });

  it('a changed contact resolves the rate again', async () => {
    const docs = {
      'sales_invoices:7': { ...stored['sales_invoices:7'], customer_id: 3 },
    };
    const body: any = { customerId: 2, invoiceDate: '2026-01-15' };
    await check('1.1', docs).apply(rule, body, { id: '7' });
    expect(body.exchangeRate).toBe(1.1);
  });

  it('a rate the user entered on the edit wins', async () => {
    const body: any = { customerId: 2, exchangeRate: '1.3' };
    await check('1.1', stored).apply(rule, body, { id: '7' });
    expect(body.exchangeRate).toBe(1.3);
  });
});
