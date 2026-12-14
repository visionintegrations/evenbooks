import { LedgerRowsReader } from './LedgerRowsReader.service';

jest.mock('../Dimensions/reportDimensionScope', () => ({
  ...jest.requireActual('../Dimensions/reportDimensionScope'),
  withReportDimensionFilter: async (_f: unknown, fn: () => Promise<unknown>) =>
    fn(),
}));

const METHODS = [
  'modify',
  'select',
  'orderBy',
  'limit',
  'count',
  'distinct',
  'where',
  'whereIn',
  'whereNotNull',
  'min',
  'groupBy',
];

/** A chainable fake ledger query: records calls and applies `limit` like the database. */
const setup = (ledger: any[]) => {
  const queries: any[] = [];
  const makeQuery = () => {
    const q: any = { calls: [] as Array<[string, any[]]> };
    const has = (m: string) => q.calls.find(([n]: [string]) => n === m);
    METHODS.forEach((m) => {
      q[m] = (...args: any[]) => {
        q.calls.push([m, args]);
        return q;
      };
    });
    q.onBuild = (fn: (b: unknown) => void) => {
      fn(q);
      return q;
    };
    q.then = (res: any, rej: any) => {
      let out: unknown[] = ledger;
      if (has('count')) out = [{ count: ledger.length }];
      else if (has('min')) out = [];
      else if (has('limit')) out = ledger.slice(0, has('limit')[1][0]);
      return Promise.resolve(out).then(res, rej);
    };
    queries.push(q);
    return q;
  };
  const model = () => ({ query: makeQuery });
  const reader = new LedgerRowsReader(
    model as any,
    model as any,
    model as any,
    model as any,
    {} as any,
  );
  return { reader, queries };
};

const raw = (id: number) => ({
  id,
  date: `2026-03-${String(id).padStart(2, '0')}`,
  accountId: 1,
  referenceType: 'ManualJournal',
  referenceId: id,
  transactionType: null,
  transactionNumber: null,
  referenceNumber: null,
  note: null,
  debit: 1,
  credit: 0,
  contactId: null,
  index: 1,
});

const filter = { basis: 'accrual' as const, dimension: null };

describe('C3 ledger reader caps transaction reports in the database', () => {
  it('fetches limit + 1 sorted rows, returns at most limit, and counts the rest', async () => {
    const { reader, queries } = setup([1, 2, 3, 4, 5].map(raw));
    const res = await reader.readFirst(filter, 2);
    expect(res.rows.map((r) => r.id)).toEqual([1, 2]);
    expect(res.total).toBe(5);

    const main = queries[0];
    const limit = main.calls.find(([m]: [string]) => m === 'limit');
    expect(limit[1]).toEqual([3]);
    const order = main.calls.find(([m]: [string]) => m === 'orderBy');
    expect(order[1][0].map((o: any) => o.column)).toEqual([
      'date',
      'referenceType',
      'referenceId',
      'index',
      'id',
    ]);
    expect(
      queries.some((q) => q.calls.some(([m]: [string]) => m === 'count')),
    ).toBe(true);
  });

  it('below the cap returns every row and skips the COUNT', async () => {
    const { reader, queries } = setup([1, 2].map(raw));
    const res = await reader.readFirst(filter, 5);
    expect(res.rows.map((r) => r.id)).toEqual([1, 2]);
    expect(res.total).toBe(2);
    expect(
      queries.some((q) => q.calls.some(([m]: [string]) => m === 'count')),
    ).toBe(false);
  });

  it('looks up transaction contacts for the returned rows only', async () => {
    const { reader, queries } = setup([1, 2, 3, 4, 5].map(raw));
    await reader.readFirst(filter, 2);
    const contactLookup = queries.find((q) =>
      q.calls.some(([m]: [string]) => m === 'min'),
    );
    const ids = contactLookup.calls.find(
      ([m, a]: [string, any[]]) => m === 'whereIn' && a[0] === 'referenceId',
    );
    expect(ids[1][1]).toEqual([1, 2]);
  });

  it('an empty account selection reads nothing', async () => {
    const { reader, queries } = setup([1].map(raw));
    const res = await reader.readFirst({ ...filter, accountIds: [] }, 2);
    expect(res).toEqual({ rows: [], total: 0 });
    expect(queries).toHaveLength(0);
  });
});
