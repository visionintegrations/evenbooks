import { UndepositedFundsService } from './UndepositedFunds.service';
import {
  registerUndepositedSource,
  undepositedItemTypes,
} from './UndepositedSources';

/** Chainable query stub resolving to `rows` (findOne resolves to `one`). */
const proxy = (rows: any[], one?: any) => () =>
  ({
    query: () => {
      const q: any = {
        where: () => q,
        whereIn: () => q,
        whereNull: () => q,
        whereNotNull: () => q,
        select: () => q,
        withGraphFetched: () => q,
        findOne: () => Promise.resolve(one),
        then: (res: any, rej: any) => Promise.resolve(rows).then(res, rej),
      };
      return q;
    },
  }) as any;

describe('A5 undeposited source registry (B1 customer deposits)', () => {
  registerUndepositedSource({
    type: 'customer_deposit',
    list: async () => [
      {
        id: 1,
        date: '2026-12-01',
        number: 'RET-1',
        referenceNo: 'RET-1',
        customerId: 5,
        customerName: 'Lakeside Studio',
        currencyCode: 'USD',
        amount: 1000,
        description: 'Customer deposit RET-1',
      },
      {
        id: 2,
        date: '2026-11-30',
        number: null,
        referenceNo: null,
        customerId: 5,
        customerName: 'Lakeside Studio',
        currencyCode: 'USD',
        amount: 250,
      },
    ],
    lock: async () => null,
  });

  it('lists registered items next to payments, minus the ones in a live deposit', async () => {
    const service = new UndepositedFundsService(
      {} as any,
      proxy([], { id: 10 }),
      proxy([]),
      proxy([]),
      proxy([]),
      // deposit line holding customer deposit 2
      proxy([{ type: 'customer_deposit', sourceId: 2 }]),
    );
    const items = await service.getItems();
    expect(items).toEqual([
      expect.objectContaining({
        type: 'customer_deposit',
        id: 1,
        amount: 1000,
      }),
    ]);
    expect(items[0]).not.toHaveProperty('description');
  });

  it('M7d: lists an online payment net of its refund documents out of Undeposited Funds, and drops one netted to zero', async () => {
    const payments = [
      {
        id: 21,
        paymentDate: '2026-12-02',
        customerId: 5,
        currencyCode: 'USD',
        localAmount: 200,
      },
      {
        id: 22,
        paymentDate: '2026-12-03',
        customerId: 5,
        currencyCode: 'USD',
        localAmount: 80,
      },
    ];
    const refundRows = [
      { paymentReceivedId: 21, amount: '50.000', creditPart: '0.000' },
      { paymentReceivedId: 22, amount: '80.000', creditPart: '0.000' },
    ];
    const db: any = () => {
      const q: any = {
        whereIn: () => q,
        where: () => q,
        select: () => q,
        then: (res: any, rej: any) =>
          Promise.resolve(refundRows).then(res, rej),
      };
      return q;
    };
    const paymentProxy = () => {
      const p: any = proxy(payments)();
      p.knex = () => db;
      return p;
    };
    const service = new UndepositedFundsService(
      {} as any,
      proxy([], { id: 10 }),
      proxy([]),
      paymentProxy as any,
      proxy([]),
      proxy([{ type: 'customer_deposit', sourceId: 2 }]),
    );
    const items = (await service.getItems()).filter(
      (i) => i.type === 'payment_received',
    );
    expect(items).toEqual([expect.objectContaining({ id: 21, amount: 150 })]);
  });

  it('exposes the registered type', () => {
    expect(undepositedItemTypes()).toContain('customer_deposit');
  });
});
