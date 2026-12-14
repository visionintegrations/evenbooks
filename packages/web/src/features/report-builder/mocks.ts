/** In-memory report builder for "Explore with sample data" (invented rows; nothing is sent anywhere). */
import type { ReportTable } from '@/features/reports/report-model';
import type {
  BuilderField,
  ReportBuilderSource,
  ReportGroup,
  ReportSpec,
  SavedBuilderReport,
  Source,
} from './types';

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
const SAMPLE: Row[] = [
  {
    date: '2026-01-08',
    month: '2026-01',
    transaction_type: 'Invoice',
    num: '1001',
    contact: 'Harbor Bakery',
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
    num: '1002',
    contact: 'Lakeside Cafe',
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
const saved = new Map<number, SavedBuilderReport>();
let nextId = 1;

function runSample(spec: ReportSpec): ReportTable {
  const fields = FIELDS[spec.source];
  const keys = spec.pivot ? [spec.pivot.rowField, 'amount'] : spec.columns;
  const columns = keys.map((k) => {
    const f = fields.find((x) => x.key === k);
    return {
      key: k,
      label: f?.label ?? k,
      type: f?.type === 'money' ? ('money' as const) : ('text' as const),
    };
  });
  const rows = spec.source === 'transactions' ? SAMPLE : [];
  const sums = (list: Row[]) =>
    Object.fromEntries(
      columns
        .filter((c) => c.type === 'money')
        .map((c) => [c.key, list.reduce((a, r) => a + Number(r[c.key] ?? 0), 0)]),
    );
  return {
    title: spec.title || 'Custom report',
    sample: true,
    columns,
    rows: [
      ...rows.map((r, i) => ({
        id: `r${i}`,
        kind: 'data' as const,
        cells: Object.fromEntries(columns.map((c) => [c.key, r[c.key] ?? null])),
      })),
      {
        id: 'grand_total',
        kind: 'grand_total' as const,
        cells: { [columns[0]?.key ?? 'total']: 'TOTAL', ...sums(rows) },
      },
    ],
  };
}

export const reportBuilderSample: ReportBuilderSource = {
  async fields(source) {
    return FIELDS[source];
  },
  async run(spec) {
    return runSample(spec);
  },
  async exportFile() {
    throw new Error('Export needs a signed-in company. Sample data cannot be exported.');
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
    const r = saved.get(id);
    if (!r) throw new Error('Saved report not found.');
    return r;
  },
  async save(input, id) {
    const r = { ...input, id: id ?? nextId++ };
    saved.set(r.id, r);
    return r;
  },
};
