import { describe, expect, it } from 'vitest';
import {
  csvField,
  filterRows,
  flattenRows,
  headerGroups,
  mapEngineTable,
  mapObReport,
  toCsv,
  type ReportTable,
} from './report-model';

function at<T>(list: T[] | undefined, i: number): T {
  const v = list?.[i];
  if (v === undefined) throw new Error(`no item ${i}`);
  return v;
}

const fmt = (v: string | number | null) => (v === null ? '' : String(v));

describe('csvField', () => {
  it('quotes per RFC 4180', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('line\nbreak')).toBe('"line\nbreak"');
    expect(csvField(null)).toBe('');
    expect(csvField(12.5)).toBe('12.5');
  });

  it('neutralises formula-like text', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('+1+2')).toBe("'+1+2");
    expect(csvField('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvField('-cmd')).toBe("'-cmd");
  });

  it('neutralises formulas hidden behind leading whitespace', () => {
    expect(csvField('  =1+1')).toBe("'  =1+1");
    expect(csvField('\t=1+1')).toBe("'\t=1+1");
    expect(csvField(' @x')).toBe("' @x");
  });

  it('keeps plain negative numbers as numbers', () => {
    expect(csvField('-1,234.50')).toBe('"-1,234.50"');
    expect(csvField('-12')).toBe('-12');
  });
});

describe('toCsv', () => {
  it('neutralises an indented child row whose name starts with a formula', () => {
    const table: ReportTable = {
      title: 'T',
      columns: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'total', label: 'Total', type: 'money' },
      ],
      rows: [
        {
          id: '1',
          kind: 'section',
          cells: { name: 'Income', total: null },
          children: [{ id: '2', kind: 'data', cells: { name: '=cmd|calc', total: 10 } }],
        },
      ],
    };
    const lines = toCsv(table, [], fmt).split('\r\n');
    expect(lines[0]).toBe('Name,Total');
    expect(lines[1]).toBe('Income,');
    expect(lines[2]).toBe("'  =cmd|calc,10");
  });
});

describe('mapObReport', () => {
  it('camelises column and drill keys to match camelised cells, and maps row kinds and links', () => {
    const t = mapObReport({
      title: 'P&L by Customer',
      columns: [
        { key: 'name', label: 'Account', type: 'text' },
        { key: 'customer_12', label: 'Acme', type: 'money' },
      ],
      rows: [
        {
          id: 'income',
          rowType: 'section',
          cells: { name: 'Income', customer12: null },
          children: [
            {
              id: 7,
              cells: { name: 'Sales', customer12: 100.5 },
              drill: { customer_12: { account_ids: [7], contact_ids: [12] } },
              link: { referenceType: 'SaleInvoice', referenceId: 3 },
            },
          ],
        },
        { id: 'net', rowType: 'grand_total', cells: { name: 'Net income', customer12: 100.5 } },
      ],
    });
    expect(t.columns.map((c) => c.key)).toEqual(['name', 'customer12']);
    expect(at(t.rows, 0).kind).toBe('section');
    const child = at(at(t.rows, 0).children, 0);
    expect(child.id).toBe('7');
    expect(child.kind).toBe('data');
    expect(Object.keys(child.drill ?? {})).toEqual(['customer12']);
    expect(child.link).toEqual({ referenceType: 'SaleInvoice', referenceId: '3' });
    expect(at(t.rows, 1).kind).toBe('grand_total');
    expect(child.cells[at(t.columns, 1).key]).toBe(100.5);
  });
});

describe('mapEngineTable', () => {
  it('flattens nested columns, matches cells by position and adds account drills', () => {
    const t = mapEngineTable(
      {
        table: {
          columns: [
            { key: 'name', label: 'Account' },
            {
              key: 'total',
              label: 'Total',
              children: [
                { key: 'total', label: 'Total' },
                { key: 'prev', label: 'Previous period' },
              ],
            },
          ],
          rows: [
            {
              id: 'INCOME',
              rowTypes: ['ACCOUNTS'],
              cells: [{ value: 'Income' }, { value: '' }, { value: '' }],
              children: [
                {
                  id: 41,
                  rowTypes: ['ACCOUNT'],
                  cells: [{ value: 'Sales' }, { value: '$1,000.00' }, { value: '$900.00' }],
                },
              ],
            },
            {
              id: 'TOTAL_INCOME',
              rowTypes: ['TOTAL'],
              cells: [{ value: 'Total Income' }, { value: '$1,000.00' }, { value: '$900.00' }],
            },
          ],
        },
      },
      'Profit and Loss',
      { accountDrill: (id) => ({ c1: { account_ids: [id] } }) },
    );
    expect(t.columns.map((c) => c.label)).toEqual(['Account', 'Total', 'Total - Previous period']);
    expect(t.columns.map((c) => c.type)).toEqual(['text', 'money', 'money']);
    expect(at(t.rows, 0).kind).toBe('section');
    const sales = at(at(t.rows, 0).children, 0);
    expect(sales.cells).toEqual({ c0: 'Sales', c1: '$1,000.00', c2: '$900.00' });
    expect(sales.drill).toEqual({ c1: { account_ids: ['41'] } });
    expect(at(t.rows, 1).kind).toBe('total');
    expect(at(t.rows, 1).drill).toBeUndefined();
  });
});

describe('filterRows', () => {
  const columns: ReportTable['columns'] = [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'amt', label: 'Amount', type: 'money' },
  ];
  const rows: ReportTable['rows'] = [
    {
      id: 's',
      kind: 'section',
      cells: { name: 'Expenses', amt: null },
      children: [
        { id: 'a', kind: 'data', cells: { name: 'Rent', amt: '$0.00' } },
        { id: 'b', kind: 'data', cells: { name: 'Fuel', amt: '($12.00)' } },
        {
          id: 'c',
          kind: 'data',
          cells: { name: 'Doc', amt: 0 },
          link: { referenceType: 'Bill', referenceId: '1' },
        },
      ],
    },
    { id: 't', kind: 'total', cells: { name: 'Total', amt: 0 } },
  ];

  it('keeps everything for "all"', () => {
    expect(filterRows(rows, columns, 'all')).toBe(rows);
  });

  it('hides zero data rows but keeps totals, sections, negatives and linked documents', () => {
    const out = filterRows(rows, columns, 'nonzero');
    expect(flattenRows(out).map((r) => r.row.id)).toEqual(['s', 'b', 'c', 't']);
  });
});

describe('mapObReport truncation', () => {
  it('keeps the line counts when the engine cut the report', () => {
    const t = mapObReport({
      title: 'Transaction Detail by Account',
      columns: [{ key: 'amount', label: 'Amount', type: 'money' }],
      rows: [],
      notice: 'Too long',
      truncated: { shown: 10000, total: 12500 },
    });
    expect(t.truncated).toEqual({ shown: 10000, total: 12500 });
    expect(t.notice).toBe('Too long');
  });
});

describe('grouped columns (Budget vs. Actuals)', () => {
  const cols: ReportTable['columns'] = [
    { key: 'name', label: '', type: 'text' },
    { key: 'janBudget', label: 'Budget', type: 'money', group: 'Jan 2026' },
    { key: 'janActual', label: 'Actual', type: 'money', group: 'Jan 2026' },
    { key: 'totalBudget', label: 'Budget', type: 'money', group: 'Total' },
    { key: 'totalPct', label: '% of budget', type: 'number', group: 'Total' },
  ];

  it('builds the upper header row from consecutive groups', () => {
    expect(headerGroups(cols)).toEqual([
      { label: '', span: 1 },
      { label: 'Jan 2026', span: 2 },
      { label: 'Total', span: 2 },
    ]);
    expect(headerGroups(cols.map(({ group: _g, ...c }) => c))).toBeNull();
  });

  it('keeps groups from the engine and labels CSV columns "<group> <label>"', () => {
    const t = mapObReport({
      title: 'Budget vs. Actuals',
      columns: [
        { key: 'name', label: '', type: 'text', group: null },
        { key: 'total__budget', label: 'Budget', type: 'money', group: 'Total' },
      ],
      rows: [{ id: 'a', rowType: 'data', cells: { name: 'Rent', total_Budget: 5 } }],
    });
    expect(t.columns).toEqual([
      { key: 'name', label: '', type: 'text' },
      { key: 'total_Budget', label: 'Budget', type: 'money', group: 'Total' },
    ]);
    expect(toCsv(t, [], (v) => String(v)).split('\r\n')[0]).toBe(',Total Budget');
  });
});
