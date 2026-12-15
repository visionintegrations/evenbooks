import 'reflect-metadata';
import { OPTIONAL_DEPS_METADATA } from '@nestjs/common/constants';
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

  it('the tenant connection is a required dependency (keep-rate-on-edit never silently off)', () => {
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, FxRequestCheckService) ?? [],
    ).toEqual([]);
  });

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

describe('Evenbooks document flows (R5/R7 coverage)', () => {
  it('a foreign vendor PO resolves the rate instead of defaulting to 1', async () => {
    const rule = matchFxRoute('POST', '/api/ob/purchase-orders')!;
    expect(rule).toMatchObject({ kind: 'document', dateKey: 'poDate' });
    const body: any = { vendorId: 2, poDate: '2026-01-15' };
    await check().apply(rule, body);
    expect(body.exchangeRate).toBe(1.1);
    expect(matchFxRoute('PUT', '/api/ob/purchase-orders/:id')).toMatchObject({
      kind: 'document',
    });
  });

  it('ob/bills and ob/sale-invoices resolve the rate like the upstream routes', () => {
    expect(matchFxRoute('POST', 'ob/bills')).toMatchObject({
      kind: 'document',
      contactKey: 'vendorId',
    });
    expect(matchFxRoute('PUT', 'ob/sale-invoices/:id')).toMatchObject({
      kind: 'document',
      contactKey: 'customerId',
    });
  });

  it('ob/expenses refuses a foreign account or payee', async () => {
    const rule = matchFxRoute('POST', 'ob/expenses')!;
    await expect(
      check().apply(rule, { paymentAccountId: 20 }),
    ).rejects.toMatchObject({ errorType: 'FOREIGN_CURRENCY_NOT_SUPPORTED' });
  });
});

describe('Recurring runs (R5)', () => {
  it('a recurring invoice resolves the rate at the generated date, ignoring the saved one', async () => {
    const dates: unknown[] = [];
    const svc = new FxRequestCheckService(
      {
        baseCurrency: async () => 'USD',
        resolve: async (_c: string, d: unknown) => (dates.push(d), '1.2'),
      } as any,
      {} as any,
      modelRows([{ id: 2, currencyCode: 'EUR' }]) as any,
      modelRows([]) as any,
      (() => () => {
        throw new Error('no document lookup expected');
      }) as any,
    );
    const dto: any = {
      customerId: 2,
      invoiceDate: '2026-03-01',
      exchangeRate: 1.05,
    };
    await svc.prepareRecurring('invoice', dto);
    expect(dto.exchangeRate).toBe(1.2);
    expect(dates).toEqual(['2026-03-01']);
  });

  it('a recurring home-currency bill gets rate 1', async () => {
    const dto: any = { vendorId: 1, billDate: '2026-03-01', exchangeRate: 3 };
    await check().prepareRecurring('bill', dto);
    expect(dto.exchangeRate).toBe(1);
  });

  it('a recurring expense or journal touching a foreign account is refused', async () => {
    await expect(
      check().prepareRecurring('journal_entry', {
        entries: [{ accountId: 20, debit: 5 }],
      }),
    ).rejects.toMatchObject({ errorType: 'FOREIGN_CURRENCY_NOT_SUPPORTED' });
    await expect(
      check().prepareRecurring('expense', { paymentAccountId: 10 }),
    ).resolves.toBeUndefined();
  });
});

describe('Refunds of foreign credit notes and vendor credits (R7, 1b)', () => {
  it.each([
    [
      '/api/credit-notes/:creditNoteId/refunds',
      { creditNoteId: '5' },
      'credit_notes:5',
    ],
    [
      '/api/vendor-credits/:vendorCreditId/refund',
      { vendorCreditId: '6' },
      'vendor_credits:6',
    ],
  ])(
    '%s is refused for a foreign credit (the refund would post unconverted)',
    async (path, params, key) => {
      const rule = matchFxRoute('POST', path);
      expect(rule).toEqual({ kind: 'foreign-credit-refund' });
      await expect(
        check('1.1', { [key]: { currency_code: 'EUR' } }).apply(
          rule!,
          { fromAccountId: 10, depositAccountId: 10, amount: 5 },
          params,
        ),
      ).rejects.toMatchObject({ errorType: 'FOREIGN_CURRENCY_NOT_SUPPORTED' });
    },
  );

  it('a home-currency credit can still be refunded', async () => {
    const rule = matchFxRoute(
      'POST',
      '/api/credit-notes/:creditNoteId/refunds',
    )!;
    await expect(
      check('1.1', { 'credit_notes:5': { currency_code: 'USD' } }).apply(
        rule,
        { fromAccountId: 10, amount: 5 },
        { creditNoteId: '5' },
      ),
    ).resolves.toBeUndefined();
  });
});
