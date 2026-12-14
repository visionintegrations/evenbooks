import {
  BuilderRow,
  ReportTooLargeError,
  buildReport,
  toTableData,
} from './aggregate';
import { buildCatalogue } from './catalogue';
import { ReportSpec, validateSpec } from './spec';

const custom = [
  {
    id: 4,
    name: 'Crew',
    dataType: 'dropdown',
    options: ['North', 'South'],
    active: true,
    entityTypes: ['SaleInvoice'],
  },
];
const catalogue = buildCatalogue('transactions', custom);
const specOf = (raw: any): ReportSpec => {
  const res = validateSpec({ source: 'transactions', ...raw }, (s) =>
    buildCatalogue(s, custom),
  );
  if ('error' in res) throw new Error(res.message);
  return res.spec;
};
const row = (
  account: string,
  month: string,
  amount: bigint,
  crew: string | null,
): BuilderRow => ({
  values: {
    account,
    month,
    date: `${month}-15`,
    amount,
    debit: amount,
    credit: 0n,
    cf_4: crew,
  },
  link: { referenceType: 'SaleInvoice', referenceId: 1 },
});
// 0.333 + 0.333 + 0.334 must total exactly 1.00 (summed in milli, rounded once).
const rows = [
  row('Sales', '2026-01', 333n, 'North'),
  row('Sales', '2026-02', 333n, 'South'),
  row('Sales', '2026-02', 334n, null),
  row('Rent', '2026-01', 120_500n, 'North'),
];
const run = (raw: any, list = rows) =>
  buildReport(list, { title: 'T', spec: specOf(raw), catalogue });

describe('M7.4d builder aggregation', () => {
  it('lists rows with a grand total equal to the exact sum', () => {
    const r = run({ columns: ['date', 'account', 'amount'] });
    expect(r.rows).toHaveLength(5);
    expect(r.rows[4]).toMatchObject({
      rowType: 'grand_total',
      cells: { date: 'TOTAL', amount: 121.5 },
    });
    expect(r.rows[0].link).toEqual({
      referenceType: 'SaleInvoice',
      referenceId: 1,
    });
  });

  it('groups by a custom field partition the total (Not specified included)', () => {
    const r = run({ columns: ['account', 'amount'], groupBy: ['cf_4'] });
    const sections = r.rows.filter((x) => x.rowType === 'section');
    expect(sections.map((s) => s.cells.account)).toEqual([
      'North',
      'South',
      'Not specified',
    ]);
    const subtotals = sections.map(
      (s) => s.children!.at(-1)!.cells.amount as number,
    );
    expect(subtotals).toEqual([120.83, 0.33, 0.33]);
    expect(r.totals!.amount).toBe(121.5);
    // Subtotals are rounded per cell; the exact milli sum is the grand total.
    const cents = subtotals.reduce((a, b) => a + Math.round(b * 100), 0);
    expect(
      Math.abs(cents - Math.round(r.totals!.amount * 100)),
    ).toBeLessThanOrEqual(1);
  });

  it('two group levels nest with their own totals; detail off shows subtotals only', () => {
    const r = run({
      columns: ['amount', 'date'],
      groupBy: ['account', 'month'],
      detail: false,
    });
    expect(r.columns[0]).toEqual({ key: 'group', label: '', type: 'text' });
    const rent = r.rows[0];
    expect(rent.cells.group).toBe('Rent');
    expect(rent.children!.map((c) => c.rowType)).toEqual(['section', 'total']);
    expect(rent.children![0].children).toEqual([
      expect.objectContaining({
        rowType: 'total',
        cells: { group: 'Total for 2026-01', amount: 120.5 },
      }),
    ]);
  });

  it('sorts rows stably by the spec', () => {
    const r = run({
      columns: ['date', 'amount'],
      sort: [{ field: 'amount', direction: 'desc' }],
    });
    expect(r.rows.slice(0, 4).map((x) => x.cells.amount)).toEqual([
      120.5, 0.33, 0.33, 0.33,
    ]);
  });

  it('pivot row totals and column totals agree with the grand total', () => {
    const r = run({
      columns: [],
      pivot: {
        rowField: 'account',
        columnField: 'month',
        measure: 'amount',
        aggregate: 'sum',
      },
    });
    expect(r.columns.map((c) => c.label)).toEqual([
      'Account',
      '2026-01',
      '2026-02',
      'Total',
    ]);
    const grand = r.rows.at(-1)!;
    const body = r.rows.slice(0, -1);
    expect(body.map((b) => b.cells.row)).toEqual(['Rent', 'Sales']);
    expect(grand.cells).toEqual({
      row: 'TOTAL',
      p_0: 120.83,
      p_1: 0.67,
      total: 121.5,
    });
    body.forEach((b) => {
      expect((b.cells.p_0 as number) + (b.cells.p_1 as number)).toBeCloseTo(
        b.cells.total as number,
        2,
      );
    });
    const count = run({
      columns: [],
      pivot: { rowField: 'cf_4', columnField: 'account', aggregate: 'count' },
    });
    expect(count.rows.at(-1)!.cells.total).toBe(4);
  });

  it('refuses a pivot with more than 25 columns', () => {
    const many = Array.from({ length: 26 }, (_, i) =>
      row('Sales', `2026-${String(i).padStart(2, '0')}`, 1000n, null),
    );
    expect(() =>
      run(
        {
          columns: [],
          pivot: {
            rowField: 'account',
            columnField: 'month',
            aggregate: 'count',
          },
        },
        many,
      ),
    ).toThrow(ReportTooLargeError);
  });

  it('flattens to an export table with the same totals', () => {
    const r = run({ columns: ['account', 'amount'], groupBy: ['account'] });
    const t = toTableData(r);
    expect(t.columns.map((c) => c.label)).toEqual(['Account', 'Amount']);
    expect(t.rows.at(-1)!.cells.map((c) => c.value)).toEqual([
      'TOTAL',
      '121.5',
    ]);
    expect(t.rows[1].cells[0].value).toBe('  Rent');
  });
});
