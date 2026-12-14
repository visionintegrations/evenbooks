import { ObReportsService } from './ObReports.service';
import { toMilli } from './money';
import { AccountInfo, LedgerRow } from './report.types';

// Record the dimension filter each query runs under (the real scope needs a request context).
const scopes: unknown[] = [];
jest.mock('../Dimensions/reportDimensionScope', () => ({
  ...jest.requireActual('../Dimensions/reportDimensionScope'),
  withReportDimensionFilter: async (
    filter: unknown,
    fn: () => Promise<unknown>,
  ) => {
    scopes.push(filter);
    return fn();
  },
}));

const ACCOUNTS = new Map<number, AccountInfo>([
  [
    1,
    {
      id: 1,
      name: 'Checking',
      accountType: 'bank',
      normal: 'debit',
      code: null,
      parentAccountId: null,
    },
  ],
  [
    2,
    {
      id: 2,
      name: 'Office',
      accountType: 'expense',
      normal: 'debit',
      code: null,
      parentAccountId: null,
    },
  ],
] as Array<[number, AccountInfo]>);

const ledgerRow = (
  id: number,
  date: string,
  accountId: number,
  debit: number,
  credit: number,
  contactId: number | null,
): LedgerRow => ({
  id,
  date,
  accountId,
  referenceType: 'Expense',
  referenceId: id,
  transactionType: null,
  transactionNumber: null,
  referenceNumber: null,
  note: null,
  debit: toMilli(debit),
  credit: toMilli(credit),
  contactId,
  contactName: null,
  contactKind: contactId ? 'vendor' : null,
  index: 1,
});

/** A chainable fake Objection query that resolves to `rows`. */
const fakeQuery = (rows: unknown[]) => {
  const q: any = {
    calls: [] as Array<[string, unknown[]]>,
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(res, rej),
  };
  ['modify', 'whereBetween', 'orderBy', 'whereRaw', 'whereIn', 'where'].forEach(
    (m) => {
      q[m] = (...args: unknown[]) => {
        q.calls.push([m, args]);
        return q;
      };
    },
  );
  q.onBuild = (fn: (b: unknown) => void) => {
    fn(q);
    return q;
  };
  return q;
};

const setup = (
  opts: {
    invoices?: unknown[];
    payments?: unknown[];
    ledger?: LedgerRow[];
  } = {},
) => {
  const invoiceQuery = fakeQuery(opts.invoices ?? []);
  const paymentQuery = fakeQuery(opts.payments ?? []);
  const reads: any[] = [];
  const reader: any = {
    accounts: async () => ACCOUNTS,
    contacts: async () => new Map(),
    read: async (f: any) => {
      reads.push(f);
      return (opts.ledger ?? []).filter(
        (r) =>
          (!f.fromDate || r.date >= f.fromDate) &&
          (!f.toDate || r.date <= f.toDate),
      );
    },
    openingBalances: jest.fn(
      async (_a: unknown, ids: number[]) => new Map(ids.map((id) => [id, 0n])),
    ),
    transactionLines: async () => new Map(),
  };
  const basis: any = { resolve: async (b: string) => b ?? 'accrual' };
  const svc = new ObReportsService(
    reader,
    basis,
    (() => ({ query: () => invoiceQuery })) as any,
    (() => ({ query: () => fakeQuery([]) })) as any,
    (() => ({ query: () => paymentQuery })) as any,
  );
  return { svc, invoiceQuery, paymentQuery, reader, reads };
};

beforeEach(() => scopes.splice(0));

describe('C3 document lists honour Class/Location', () => {
  it('Invoice List runs under the dimension filter', async () => {
    const { svc } = setup();
    await svc.documentList({ type: 'invoice', classIds: [5] } as any);
    expect(scopes).toContainEqual(expect.objectContaining({ optionIds: [5] }));
  });

  it('Bill Payment List keeps payments with a matching ledger line only', async () => {
    const { svc, paymentQuery } = setup();
    await svc.documentList({ type: 'bill_payment', locationIds: [7] } as any);
    const raw = paymentQuery.calls.find(([m]: [string]) => m === 'whereRaw');
    expect(raw).toBeDefined();
    expect(raw[1][1]).toEqual(expect.arrayContaining(['BillPayment', 7]));
  });

  it('without a filter the lists add no condition', async () => {
    const { svc, paymentQuery } = setup();
    await svc.documentList({ type: 'bill_payment' } as any);
    expect(paymentQuery.calls.some(([m]: [string]) => m === 'whereRaw')).toBe(
      false,
    );
  });
});

describe('C3 beginning balances with a customer/vendor filter', () => {
  it('sums only that contact’s earlier lines', async () => {
    const ledger = [
      ledgerRow(1, '2026-01-10', 2, 40, 0, 9), // vendor 9, before the period
      ledgerRow(2, '2026-01-12', 2, 25, 0, 8), // another vendor, before the period
      ledgerRow(3, '2026-03-05', 2, 10, 0, 9), // vendor 9, in the period
    ];
    const { svc, reader } = setup({ ledger });
    const res = await svc.transactions({
      fromDate: '2026-03-01',
      toDate: '2026-03-31',
      accountIds: [2],
      contactIds: [9],
      openingBalance: true,
      groupBy: 'account',
    } as any);
    const section = res.rows.find((r) => r.id.startsWith('account_2'))!;
    const opening = section.children!.find((r) => r.id.endsWith('_opening'))!;
    expect(opening.cells.balance).toBe(40);
    const total = section.children!.find((r) => r.rowType === 'total')!;
    expect(total.cells.amount).toBe(50);
    // The unfiltered (all-contacts) SQL sum is not used for a contact filter.
    expect(reader.openingBalances).not.toHaveBeenCalled();
  });
});

describe('C3 transaction report truncation', () => {
  it('flags a truncated report with the line counts', async () => {
    const ledger = [1, 2, 3].map((i) =>
      ledgerRow(i, `2026-03-0${i}`, 2, 1, 0, null),
    );
    const { svc } = setup({ ledger });
    const res = await svc.transactions(
      { fromDate: '2026-03-01', toDate: '2026-03-31', groupBy: 'none' } as any,
      { maxRows: 2 },
    );
    expect(res.truncated).toEqual({ shown: 2, total: 3 });
    expect(res.notice).toMatch(/first 2 of 3 lines/);
  });
});
