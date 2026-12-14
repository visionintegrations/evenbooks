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
    accounts?: Map<number, AccountInfo>;
    startMonth?: number;
  } = {},
) => {
  const invoiceQuery = fakeQuery(opts.invoices ?? []);
  const paymentQuery = fakeQuery(opts.payments ?? []);
  const reads: any[] = [];
  const firstReads: Array<{ filter: any; limit: number }> = [];
  const matching = (f: any) =>
    (opts.ledger ?? []).filter(
      (r) =>
        (!f.fromDate || r.date >= f.fromDate) &&
        (!f.toDate || r.date <= f.toDate) &&
        (!f.accountIds || f.accountIds.includes(r.accountId)),
    );
  const reader: any = {
    accounts: async () => opts.accounts ?? ACCOUNTS,
    fiscalStartMonth: async () => opts.startMonth ?? 1,
    contacts: async () => new Map(),
    read: async (f: any) => {
      reads.push(f);
      return matching(f);
    },
    // Like the database: sorted by date then id, LIMIT applied, total counted.
    readFirst: async (f: any, limit: number) => {
      firstReads.push({ filter: f, limit });
      const all = matching(f).sort(
        (a, b) => a.date.localeCompare(b.date) || a.id - b.id,
      );
      return { rows: all.slice(0, limit), total: all.length };
    },
    accountIdsWithLines: jest.fn(
      async (f: any) => new Set(matching(f).map((r) => r.accountId)),
    ),
    openingBalances: jest.fn(
      async (_a: unknown, ids: number[]) => new Map(ids.map((id) => [id, 0n])),
    ),
    transactionLines: jest.fn(async () => new Map()),
  };
  const basis: any = { resolve: async (b: string) => b ?? 'accrual' };
  const svc = new ObReportsService(
    reader,
    basis,
    (() => ({ query: () => invoiceQuery })) as any,
    (() => ({ query: () => fakeQuery([]) })) as any,
    (() => ({ query: () => paymentQuery })) as any,
  );
  return { svc, invoiceQuery, paymentQuery, reader, reads, firstReads };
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

  it('caps the query in the database and loads splits for the shown lines only', async () => {
    const ledger = [1, 2, 3, 4, 5].map((i) =>
      ledgerRow(i, `2026-03-0${i}`, 2, 1, 0, null),
    );
    const { svc, reader, reads, firstReads } = setup({ ledger });
    const res = await svc.transactions(
      { fromDate: '2026-03-01', toDate: '2026-03-31', groupBy: 'none' } as any,
      { maxRows: 2 },
    );
    expect(firstReads.map((r) => r.limit)).toEqual([2]);
    expect(reads).toEqual([]); // no unbounded read
    const shown = reader.transactionLines.mock.calls[0][0];
    expect(shown.map((r: LedgerRow) => r.id)).toEqual([1, 2]);
    const data = res.rows.filter((r) => r.rowType === 'data');
    expect(data.map((r) => r.id)).toEqual(['line_1', 'line_2']);
    expect(res.truncated).toEqual({ shown: 2, total: 5 });
    expect(
      res.rows.find((r) => r.rowType === 'grand_total')!.cells.amount,
    ).toBe(2);
  });

  it('below the cap the report is unchanged and not flagged', async () => {
    const ledger = [3, 1, 2].map((i) =>
      ledgerRow(i, `2026-03-0${i}`, 2, 1, 0, null),
    );
    const { svc } = setup({ ledger });
    const res = await svc.transactions(
      { fromDate: '2026-03-01', toDate: '2026-03-31', groupBy: 'none' } as any,
      { maxRows: 10 },
    );
    expect(res.truncated).toBeUndefined();
    expect(res.notice).toBeUndefined();
    const data = res.rows.filter((r) => r.rowType === 'data');
    expect(data.map((r) => [r.id, r.cells.date, r.link])).toEqual([
      ['line_1', '2026-03-01', { referenceType: 'Expense', referenceId: 1 }],
      ['line_2', '2026-03-02', { referenceType: 'Expense', referenceId: 2 }],
      ['line_3', '2026-03-03', { referenceType: 'Expense', referenceId: 3 }],
    ]);
  });

  it('a cut report keeps beginning-balance sections for accounts with lines past the cap', async () => {
    const ledger = [
      ledgerRow(1, '2026-03-01', 1, 1, 0, null),
      ledgerRow(2, '2026-03-02', 1, 1, 0, null),
      ledgerRow(3, '2026-03-03', 2, 1, 0, null), // past the cap of 2
    ];
    const { svc, reader } = setup({ ledger });
    const res = await svc.transactions(
      {
        fromDate: '2026-03-01',
        toDate: '2026-03-31',
        groupBy: 'account',
        openingBalance: true,
      } as any,
      { maxRows: 2 },
    );
    expect(reader.accountIdsWithLines).toHaveBeenCalled();
    const sections = res.rows
      .filter((r) => r.rowType === 'section')
      .map((r) => r.id);
    expect(sections).toEqual(['account_1', 'account_2']);
  });
});

describe('C3 Retained Earnings drill-down follows the B4 year-end roll', () => {
  // 1 Checking, 2 Office (expense), 7 Sales (income), 9 Retained Earnings.
  const accounts = new Map<number, AccountInfo>([
    ...ACCOUNTS,
    [
      7,
      {
        id: 7,
        name: 'Sales',
        accountType: 'income',
        normal: 'credit',
        code: null,
        parentAccountId: null,
      },
    ],
    [
      9,
      {
        id: 9,
        name: 'Retained Earnings',
        accountType: 'equity',
        normal: 'credit',
        code: null,
        parentAccountId: null,
        slug: 'retained-earnings',
      },
    ],
  ]);
  // July fiscal year: FY ends 2025-06-30 (net 100 - 30 = 70) and 2026-06-30 (net 500).
  const ledger = [
    ledgerRow(1, '2025-03-01', 7, 0, 100, null),
    ledgerRow(2, '2025-06-30', 2, 30, 0, null),
    ledgerRow(3, '2025-07-01', 7, 0, 500, null),
    ledgerRow(4, '2026-08-01', 7, 0, 40, null), // current fiscal year: stays in Net Income
    ledgerRow(5, '2026-02-01', 9, 0, 5, null), // posted directly to Retained Earnings
  ];
  const reTotal = (res: { rows: any[] }) =>
    res.rows.find((r) => r.rowType === 'grand_total').cells.amount;

  it('adds one line per closed fiscal year, dated the next fiscal start', async () => {
    const { svc } = setup({ ledger, accounts, startMonth: 7 });
    const res = await svc.transactions({
      toDate: '2026-12-13',
      accountIds: [9],
      groupBy: 'account',
    } as any);
    const lines = res.rows
      .flatMap((r) => r.children ?? [])
      .filter((r) => r.rowType === 'data');
    expect(lines.map((r) => [r.cells.date, r.cells.amount])).toEqual([
      ['2025-07-01', 70],
      ['2026-02-01', 5],
      ['2026-07-01', 500],
    ]);
    expect(lines[0].cells.transaction_type).toBe('Closed fiscal year');
    expect(reTotal(res)).toBe(575);
  });

  it('a January fiscal year closes calendar years instead', async () => {
    const { svc } = setup({ ledger, accounts, startMonth: 1 });
    const res = await svc.transactions({
      toDate: '2026-12-13',
      accountIds: [9],
    } as any);
    // 2025 closes on 2026-01-01 (70 + 500); 2026 is still the current year.
    expect(reTotal(res)).toBe(575);
    const res2 = await svc.transactions({
      toDate: '2026-06-30',
      accountIds: [9],
    } as any);
    expect(reTotal(res2)).toBe(575);
  });

  it('on the last day of a fiscal year nothing of that year has rolled yet', async () => {
    const { svc } = setup({ ledger, accounts, startMonth: 7 });
    const res = await svc.transactions({
      toDate: '2026-06-30',
      accountIds: [9],
    } as any);
    expect(reTotal(res)).toBe(75);
  });

  it('a period with beginning balances counts earlier closes in the opening', async () => {
    const { svc } = setup({ ledger, accounts, startMonth: 7 });
    const res = await svc.transactions({
      fromDate: '2026-01-01',
      toDate: '2026-12-13',
      accountIds: [9],
      openingBalance: true,
      groupBy: 'account',
    } as any);
    const section = res.rows.find((r) => r.id.startsWith('account_9'))!;
    const opening = section.children!.find((r) => r.id.endsWith('_opening'))!;
    expect(opening.cells.balance).toBe(70);
    const lines = section.children!.filter(
      (r) => r.rowType === 'data' && !r.id.endsWith('_opening'),
    );
    expect(lines.map((r) => r.cells.amount)).toEqual([5, 500]);
    // Ending balance = the Balance Sheet's Retained Earnings on 2026-12-13.
    expect(lines[lines.length - 1].cells.balance).toBe(575);
  });

  it('a contact filter leaves the roll out (it has no customer or vendor)', async () => {
    const { svc } = setup({ ledger, accounts, startMonth: 7 });
    const res = await svc.transactions({
      toDate: '2026-12-13',
      accountIds: [9],
      contactKind: 'customer',
    } as any);
    expect(reTotal(res)).toBe(0);
  });

  const closedRows = (res: { rows: any[] }) => {
    const walk = (rs: any[]): any[] =>
      rs.flatMap((r) => [r, ...walk(r.children ?? [])]);
    return walk(res.rows).filter(
      (r) => r.cells?.transaction_type === 'Closed fiscal year',
    );
  };

  it('an unfiltered transaction detail across a closed year has no roll row (no double count)', async () => {
    const { svc } = setup({ ledger, accounts, startMonth: 7 });
    const res = await svc.transactions({
      fromDate: '2024-01-01',
      toDate: '2026-12-13',
      groupBy: 'account',
    } as any);
    expect(closedRows(res)).toEqual([]);
  });

  it('the Balance Sheet scope still gets the roll', async () => {
    const { svc } = setup({ ledger, accounts, startMonth: 7 });
    const res = await svc.transactions({
      toDate: '2026-12-13',
      accountScope: 'balance_sheet',
      groupBy: 'account',
    } as any);
    expect(closedRows(res).map((r) => r.cells.amount)).toEqual([70, 500]);
  });
});
