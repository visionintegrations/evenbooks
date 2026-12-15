import { FxRatesService } from './FxRates.service';

/**
 * Evenbooks M8-FX: a stored rate can be deleted only while no document or
 * ledger row uses it: same currency, dated from the rate's date up to (not
 * including) the next stored rate's date, carrying the rate's value.
 */
type Row = Record<string, any>;

/** A knex stand-in over in-memory tables, supporting the calls findRateUse makes. */
const fakeKnex = (tables: Record<string, Row[]>) => {
  const knex: any = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    const b: any = {
      where: (col: string, opOrVal: any, val?: any) => {
        if (val === undefined) {
          filters.push((r) =>
            col === 'exchange_rate'
              ? Number(r[col]) === Number(opOrVal)
              : r[col] === opOrVal,
          );
        } else if (opOrVal === '>=') filters.push((r) => r[col] >= val);
        else if (opOrVal === '<') filters.push((r) => r[col] < val);
        return b;
      },
      first: async () =>
        (tables[table] ?? []).find((r) => filters.every((f) => f(r))),
    };
    return b;
  };
  knex.schema = { hasTable: async (t: string) => t in tables };
  return knex;
};

const rateModel = (rates: Row[]) => () => ({
  query: () => {
    const filters: Array<(r: Row) => boolean> = [];
    let order: 'asc' | 'desc' = 'asc';
    const b: any = {
      findById: async (id: number) => rates.find((r) => r.id === id),
      where: (col: string, opOrVal: any, val?: any) => {
        if (val === undefined) filters.push((r) => r[col] === opOrVal);
        else if (opOrVal === '>') filters.push((r) => r[col] > val);
        return b;
      },
      orderBy: (_c: string, o: 'asc' | 'desc') => ((order = o), b),
      first: async () => {
        const list = rates
          .filter((r) => filters.every((f) => f(r)))
          .sort((a, c) => (a.date < c.date ? -1 : 1));
        return order === 'asc' ? list[0] : list[list.length - 1];
      },
      deleteById: async (id: number) => {
        const i = rates.findIndex((r) => r.id === id);
        if (i >= 0) rates.splice(i, 1);
        return 1;
      },
    };
    return b;
  },
});

const service = (rates: Row[], tables: Record<string, Row[]>) =>
  new FxRatesService(rateModel(rates) as any, {} as any, () =>
    fakeKnex(tables),
  );

const rates = () => [
  { id: 1, currencyCode: 'EUR', date: '2026-12-01', rate: '1.100000000' },
  { id: 2, currencyCode: 'EUR', date: '2026-12-10', rate: '1.200000000' },
];

describe('FxRatesService.delete (delete-if-unused)', () => {
  it('refuses when an invoice dated after the rate inherits it (rate 12-01, invoice 12-05)', async () => {
    const tables = {
      sales_invoices: [
        {
          id: 7,
          currency_code: 'EUR',
          invoice_date: '2026-12-05',
          exchange_rate: '1.100000000',
        },
      ],
    };
    await expect(service(rates(), tables).delete(1)).rejects.toMatchObject({
      errorType: 'EXCHANGE_RATE_IN_USE',
    });
  });

  it('refuses when a ledger row in the window carries the rate', async () => {
    const tables = {
      accounts_transactions: [
        {
          id: 3,
          currency_code: 'EUR',
          date: '2026-12-09',
          exchange_rate: 1.1,
        },
      ],
    };
    await expect(service(rates(), tables).delete(1)).rejects.toMatchObject({
      errorType: 'EXCHANGE_RATE_IN_USE',
    });
  });

  it('refuses when a purchase order in the window carries the rate', async () => {
    const tables = {
      ob_purchase_orders: [
        {
          id: 4,
          currency_code: 'EUR',
          po_date: '2026-12-03',
          exchange_rate: '1.100000000',
        },
      ],
    };
    await expect(service(rates(), tables).delete(1)).rejects.toMatchObject({
      errorType: 'EXCHANGE_RATE_IN_USE',
    });
  });

  it('allows the delete when the only use is on or after the next rate, at another rate or in another currency', async () => {
    const list = rates();
    const tables = {
      sales_invoices: [
        {
          id: 1,
          currency_code: 'EUR',
          invoice_date: '2026-12-10',
          exchange_rate: '1.100000000',
        },
        {
          id: 2,
          currency_code: 'EUR',
          invoice_date: '2026-12-05',
          exchange_rate: '1.150000000',
        },
        {
          id: 3,
          currency_code: 'GBP',
          invoice_date: '2026-12-05',
          exchange_rate: '1.100000000',
        },
        {
          id: 4,
          currency_code: 'EUR',
          invoice_date: '2026-11-30',
          exchange_rate: '1.100000000',
        },
      ],
    };
    await expect(service(list, tables).delete(1)).resolves.toEqual({ id: 1 });
    expect(list.map((r) => r.id)).toEqual([2]);
  });

  it('the latest rate has an open-ended window', async () => {
    const tables = {
      bills: [
        {
          id: 9,
          currency_code: 'EUR',
          bill_date: '2027-03-01',
          exchange_rate: '1.200000000',
        },
      ],
    };
    await expect(service(rates(), tables).delete(2)).rejects.toMatchObject({
      errorType: 'EXCHANGE_RATE_IN_USE',
    });
  });
});
