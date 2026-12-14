/** In-memory report builder for "Explore with sample data" (invented rows; nothing is sent anywhere). */
import { reportsMock } from '@/mocks/reports';
import { toCsv, type CellValue, type ReportRow, type ReportTable } from '@/features/reports/report-model';
import type { BuilderField, ReportBuilderSource, ReportGroup, ReportSpec, Source, SpecFilter } from './types';

const text = (
  key: string,
  label: string,
  groupable = true,
  extra: Partial<BuilderField> = {},
): BuilderField => ({
  key,
  label,
  type: 'text',
  filterKind: 'text',
  groupable,
  aggregations: ['count'],
  custom: false,
  ...extra,
});
const money = (key: string, label: string): BuilderField => ({
  key,
  label,
  type: 'money',
  filterKind: 'number',
  groupable: false,
  aggregations: ['sum', 'count'],
  custom: false,
});

const FIELDS: Record<Source, BuilderField[]> = {
  transactions: [
    { ...text('date', 'Date'), type: 'date', filterKind: 'date' },
    text('month', 'Month', true, { filterKind: 'none' }),
    text('transaction_type', 'Transaction type'),
    text('num', 'Num', false),
    text('contact', 'Name'),
    text('memo', 'Memo/Description', false),
    text('account', 'Account'),
    text('account_type', 'Account type', true, {
      filterKind: 'enum',
      options: [
        { value: 'income', label: 'Income' },
        { value: 'expense', label: 'Expenses' },
      ],
    }),
    money('debit', 'Debit'),
    money('credit', 'Credit'),
    money('amount', 'Amount'),
    money('net', 'Net (debit - credit)'),
    text('cf_1', 'Crew lead', true, { custom: true }),
  ],
  customers: [text('display_name', 'Name'), text('email', 'Email', false), money('balance', 'Open balance')],
  vendors: [text('display_name', 'Name'), text('email', 'Email', false), money('balance', 'Open balance')],
  items: [text('name', 'Product/Service'), money('sell_price', 'Sales price')],
};

type Row = Record<string, string | number | null>;

/** Drill targets by Num: the sample company's seeded invoices. */
const LINKS: Record<string, { referenceType: string; referenceId: string }> = {
  '1030': { referenceType: 'SaleInvoice', referenceId: 'inv1030' },
  '1031': { referenceType: 'SaleInvoice', referenceId: 'inv1031' },
};

/** Invoices point at the sample company's seeded invoices (inv1030 Avery Chen, inv1031 Lakeside), so drills open. */
const SAMPLE: Row[] = [
  {
    date: '2026-01-08',
    month: '2026-01',
    transaction_type: 'Invoice',
    num: '1030',
    contact: 'Avery Chen',
    memo: 'Catering',
    account: 'Sales',
    account_type: 'Income',
    debit: 0,
    credit: 450,
    amount: 450,
    net: -450,
    cf_1: 'Ana',
  },
  {
    date: '2026-01-15',
    month: '2026-01',
    transaction_type: 'Expense',
    num: '',
    contact: 'Mill Street Supply',
    memo: 'Flour',
    account: 'Supplies',
    account_type: 'Expenses',
    debit: 120.5,
    credit: 0,
    amount: 120.5,
    net: 120.5,
    cf_1: null,
  },
  {
    date: '2026-02-03',
    month: '2026-02',
    transaction_type: 'Invoice',
    num: '1031',
    contact: 'Lakeside Community Center',
    memo: 'Weekly order',
    account: 'Sales',
    account_type: 'Income',
    debit: 0,
    credit: 300,
    amount: 300,
    net: -300,
    cf_1: 'Ben',
  },
];

let groups: ReportGroup[] = [{ id: 1, name: 'Month-end' }];

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v)).toLowerCase();

function matches(row: Row, f: SpecFilter): boolean {
  const v = row[f.field] ?? null;
  const list = Array.isArray(f.value) ? f.value : [f.value];
  switch (f.op) {
    case 'eq':
      return str(v) === str(f.value);
    case 'neq':
      return str(v) !== str(f.value);
    case 'in':
      return list.some((x) => str(x) === str(v));
    case 'contains':
      return str(v).includes(str(f.value));
    case 'gte':
      return typeof v === 'number' ? v >= Number(f.value) : str(v) >= str(f.value);
    case 'lte':
      return typeof v === 'number' ? v <= Number(f.value) : str(v) <= str(f.value);
    case 'between':
      return (
        matches(row, { ...f, op: 'gte', value: list[0] }) && matches(row, { ...f, op: 'lte', value: list[1] })
      );
    case 'is_empty':
      return v === null || v === '';
    case 'not_empty':
      return v !== null && v !== '';
    default:
      return true;
  }
}

/** Runs a spec over the sample rows: filters, sort, up to two group levels with subtotals, or a pivot. */
export function runSample(spec: ReportSpec): ReportTable {
  const fields = FIELDS[spec.source];
  const def = (k: string) => fields.find((x) => x.key === k);
  const col = (k: string, label?: string) => ({
    key: k,
    label: label ?? def(k)?.label ?? k,
    type: def(k)?.type === 'money' ? ('money' as const) : ('text' as const),
  });
  let rows = (spec.source === 'transactions' ? SAMPLE : []).filter((r) =>
    spec.filters.every((f) => matches(r, f)),
  );
  const s = spec.sort[0];
  if (s) {
    rows = [...rows].sort((a, b) => {
      const x = a[s.field] ?? '';
      const y = b[s.field] ?? '';
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return s.direction === 'desc' ? -c : c;
    });
  }
  const title = spec.title || 'Custom report';

  if (spec.pivot) {
    const p = spec.pivot;
    const value = (r: Row) => (p.aggregate === 'count' ? 1 : Number(r[p.measure ?? ''] ?? 0));
    const colValues = [...new Set(rows.map((r) => String(r[p.columnField] ?? '(blank)')))].sort();
    const columns = [
      col(p.rowField),
      ...colValues.map((v, i) => ({ key: `p_${i}`, label: v, type: 'money' as const })),
      { key: 'total', label: 'Total', type: 'money' as const },
    ];
    const rowValues = [...new Set(rows.map((r) => String(r[p.rowField] ?? '(blank)')))].sort();
    const cellsFor = (list: Row[]): Record<string, CellValue> => ({
      ...Object.fromEntries(
        colValues.map((v, i) => [
          `p_${i}`,
          list.filter((r) => String(r[p.columnField] ?? '(blank)') === v).reduce((a, r) => a + value(r), 0),
        ]),
      ),
      total: list.reduce((a, r) => a + value(r), 0),
    });
    return {
      title,
      sample: true,
      columns,
      rows: [
        ...rowValues.map((v, i) => ({
          id: `pr${i}`,
          kind: 'data' as const,
          cells: {
            [p.rowField]: v,
            ...cellsFor(rows.filter((r) => String(r[p.rowField] ?? '(blank)') === v)),
          },
        })),
        {
          id: 'grand_total',
          kind: 'grand_total' as const,
          cells: { [p.rowField]: 'TOTAL', ...cellsFor(rows) },
        },
      ],
    };
  }

  const columns = spec.columns.map((k) => col(k));
  const first = columns[0]?.key ?? 'total';
  const sums = (list: Row[]) =>
    Object.fromEntries(
      columns
        .filter((c) => c.type === 'money')
        .map((c) => [c.key, list.reduce((a, r) => a + Number(r[c.key] ?? 0), 0)]),
    );
  const dataRow = (r: Row, id: string): ReportRow => ({
    id,
    kind: 'data',
    cells: Object.fromEntries(columns.map((c) => [c.key, r[c.key] ?? null])),
    ...(r.num && LINKS[String(r.num)] ? { link: LINKS[String(r.num)] } : {}),
  });
  const group = (list: Row[], level: number, prefix: string): ReportRow[] => {
    const key = spec.groupBy[level];
    if (!key)
      return spec.detail || !spec.groupBy.length ? list.map((r, i) => dataRow(r, `${prefix}r${i}`)) : [];
    const values = [...new Set(list.map((r) => String(r[key] ?? '(blank)')))].sort();
    return values.flatMap((v, i) => {
      const part = list.filter((r) => String(r[key] ?? '(blank)') === v);
      const id = `${prefix}g${level}_${i}`;
      return [
        {
          id,
          kind: 'section' as const,
          cells: { [first]: v },
          children: [
            ...group(part, level + 1, `${id}_`),
            { id: `${id}_t`, kind: 'total' as const, cells: { [first]: `Total for ${v}`, ...sums(part) } },
          ],
        },
      ];
    });
  };
  return {
    title,
    sample: true,
    columns,
    rows: [
      ...group(rows, 0, ''),
      { id: 'grand_total', kind: 'grand_total' as const, cells: { [first]: 'TOTAL', ...sums(rows) } },
    ],
  };
}

const fmt = (v: CellValue) => (typeof v === 'number' ? v.toFixed(2) : String(v ?? ''));

/** Builder reports share the sample company's saved-report list (ids `sr<n>`), so the Custom reports tab lists them. */
export const reportBuilderSample: ReportBuilderSource = {
  async fields(source) {
    return FIELDS[source];
  },
  async run(spec) {
    return runSample(spec);
  },
  async exportFile(spec, kind) {
    if (kind !== 'csv')
      throw new Error('Sample data exports to CSV only. Sign in to a company for PDF or Excel.');
    const table = runSample(spec);
    return new Blob([toCsv(table, [table.title], fmt)], { type: 'text/csv;charset=utf-8' });
  },
  async groups() {
    return groups;
  },
  async createGroup(name) {
    const g = { id: groups.length + 1, name };
    groups = [...groups, g];
    return g;
  },
  async getSaved(id) {
    const r = (await reportsMock.savedReports()).find((x) => x.id === `sr${id}`);
    if (!r || r.reportType !== 'custom') throw new Error('Saved report not found.');
    const o = r.options as { spec?: ReportSpec; groupId?: number | null; shared?: boolean };
    return {
      id,
      name: r.name,
      groupId: o.groupId ?? null,
      shared: o.shared ?? true,
      spec: o.spec as ReportSpec,
    };
  },
  async save(input, id) {
    const res = await reportsMock.saveReport(id ? `sr${id}` : null, {
      name: input.name,
      reportType: 'custom',
      options: { spec: input.spec, groupId: input.groupId, shared: input.shared },
    });
    return { ...input, id: Number(res.id.replace(/\D/g, '')) };
  },
};
