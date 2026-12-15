import 'reflect-metadata';
import { of, lastValueFrom } from 'rxjs';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { knexSnakeCaseMappers } from 'objection';
import { BillPaymentsController } from '@/modules/BillPayments/BillPayments.controller';
import { PaymentReceivesController } from '@/modules/PaymentReceived/PaymentsReceived.controller';
import { FxRequestCheckService } from './FxRequestCheck.service';
import { FxRequestInterceptor } from './FxRequest.interceptor';
import { matchFxRoute } from './fx-routes';

/**
 * Evenbooks M8-FX slice 3: editing a payment goes through the FX request
 * check on the REAL upstream route (read from the controllers' Nest metadata),
 * e.g. `PUT bill-payments/:billPaymentId`, not an assumed `/:id`.
 * - An edit without a rate keeps the payment's stored rate.
 * - A deposit / payment account in a third currency is CURRENCY_MISMATCH.
 * Tenant knex rows come back camelCased (the engine's identifier mapper).
 */
const editRoute = (controller: any, method: string) => {
  const prefix = Reflect.getMetadata(PATH_METADATA, controller);
  const handler = controller.prototype[method];
  expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.PUT);
  const sub = Reflect.getMetadata(PATH_METADATA, handler);
  const param = /^:(\w+)$/.exec(sub)![1];
  return { path: `/api/${prefix}/${sub}`, param };
};

const { postProcessResponse } = knexSnakeCaseMappers({ upperCase: true });

const stored: Record<string, Array<Record<string, any>>> = {
  bills_payments: [
    {
      id: 7,
      vendor_id: 2,
      payment_date: '2026-12-01',
      exchange_rate: '1.250000000',
    },
  ],
  payment_receives: [
    {
      id: 8,
      customer_id: 2,
      payment_date: '2026-12-01',
      exchange_rate: '1.300000000',
    },
  ],
  sales_invoices: [{ id: 100, currency_code: 'EUR' }],
  bills: [{ id: 200, currency_code: 'EUR' }],
};

const tenantKnex = () => (table: string) => {
  let rows = [...(stored[table] ?? [])];
  const b: any = {
    where: (_c: string, v: any) => {
      rows = rows.filter((r) => r.id === Number(v));
      return b;
    },
    whereIn: (_c: string, v: any[]) => {
      rows = rows.filter((r) => v.map(Number).includes(r.id));
      return b;
    },
    first: async () => postProcessResponse(rows.map((r) => ({ ...r })))[0],
    select: async () => postProcessResponse(rows.map((r) => ({ ...r }))),
  };
  return b;
};

const modelRows =
  (rows: Array<{ id: number; currencyCode: string }>) => () => ({
    query: () => {
      let byId: number | null = null;
      const b: any = {
        findById: (id: number) => ((byId = Number(id)), b),
        select: () => b,
        then: (resolve: any) => resolve(rows.find((r) => r.id === byId)),
      };
      return b;
    },
  });

const service = () =>
  new FxRequestCheckService(
    {
      baseCurrency: async () => 'USD',
      resolve: async () => '1.110000000',
    } as any,
    {} as any,
    modelRows([{ id: 2, currencyCode: 'EUR' }]) as any,
    modelRows([
      { id: 10, currencyCode: 'USD' },
      { id: 30, currencyCode: 'GBP' },
    ]) as any,
    tenantKnex as any,
  );

const run = async (path: string, params: any, body: any) => {
  const interceptor = new FxRequestInterceptor(service());
  const req = { method: 'PUT', route: { path }, params, body };
  const context: any = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req }),
  };
  let handled = false;
  await lastValueFrom(
    interceptor.intercept(context, {
      handle: () => ((handled = true), of('ok')),
    }),
  );
  return { body, handled };
};

const cases = [
  {
    name: 'bill payment',
    route: editRoute(BillPaymentsController, 'editBillPayment'),
    id: '7',
    storedRate: 1.25,
    body: (account: number) => ({
      vendorId: 2,
      paymentDate: '2026-12-01',
      paymentAccountId: account,
      entries: [{ billId: 200, paymentAmount: 10 }],
    }),
    accountField: 'payment_account_id',
  },
  {
    name: 'payment received',
    route: editRoute(PaymentReceivesController, 'editPaymentReceive'),
    id: '8',
    storedRate: 1.3,
    body: (account: number) => ({
      customerId: 2,
      paymentDate: '2026-12-01',
      depositAccountId: account,
      entries: [{ invoiceId: 100, paymentAmount: 10 }],
    }),
    accountField: 'deposit_account_id',
  },
];

describe('M8-FX slice 3: payment edits on the real upstream routes', () => {
  it('bill payments are edited at PUT bill-payments/:billPaymentId upstream', () => {
    expect(cases[0].route).toEqual({
      path: '/api/bill-payments/:billPaymentId',
      param: 'billPaymentId',
    });
    for (const c of cases) {
      expect(matchFxRoute('PUT', c.route.path)).toMatchObject({
        kind: 'document',
      });
    }
  });

  it.each(cases)(
    '$name: an edit without a rate keeps the stored rate',
    async (c) => {
      const { body, handled } = await run(
        c.route.path,
        { [c.route.param]: c.id },
        c.body(10),
      );
      expect(handled).toBe(true);
      expect(body.exchangeRate).toBe(c.storedRate);
    },
  );

  it.each(cases)(
    '$name: an edit with a third-currency account is CURRENCY_MISMATCH',
    async (c) => {
      await expect(
        run(c.route.path, { [c.route.param]: c.id }, c.body(30)),
      ).rejects.toMatchObject({
        errorType: 'CURRENCY_MISMATCH',
        payload: { field: c.accountField, currencyCode: 'GBP' },
      });
    },
  );

  it.each(cases)(
    '$name: an edit that changes the date resolves the rate again',
    async (c) => {
      const { body } = await run(
        c.route.path,
        { [c.route.param]: c.id },
        { ...c.body(10), paymentDate: '2026-12-05' },
      );
      expect(body.exchangeRate).toBe(1.11);
    },
  );
});
