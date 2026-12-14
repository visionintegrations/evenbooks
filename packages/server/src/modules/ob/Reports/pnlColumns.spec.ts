import { toMilli } from './money';
import { buildPnlColumns, sumByAccountAndColumn } from './pnlColumns';
import { AccountInfo, LedgerRow, ReportRow } from './report.types';

const acc = (
  id: number,
  name: string,
  accountType: string,
  normal: string,
  parentAccountId: number | null = null,
): AccountInfo => ({ id, name, accountType, normal, parentAccountId });

const ACCOUNTS = [
  acc(1, 'Sales', 'income', 'credit'),
  acc(2, 'Cost of Goods Sold', 'cost-of-goods-sold', 'debit'),
  acc(3, 'Rent', 'expense', 'debit'),
  acc(4, 'Office', 'expense', 'debit'),
  acc(5, 'Office supplies', 'expense', 'debit', 4),
  acc(6, 'Interest income', 'other-income', 'credit'),
];

let nextId = 1;
const line = (
  accountId: number,
  debit: string,
  credit: string,
  contactId: number | null,
): LedgerRow => ({
  id: nextId++,
  date: '2026-12-01',
  accountId,
  referenceType: 'SaleInvoice',
  referenceId: 1,
  debit: toMilli(debit),
  credit: toMilli(credit),
  contactId,
  contactName: contactId ? `C${contactId}` : null,
  contactKind: contactId ? 'customer' : null,
});

const ROWS = [
  line(1, '0', '1800.00', 10),
  line(1, '0', '135.30', 11),
  line(1, '20.00', '0', 11), // a credit memo line
  line(2, '312.50', '0', null),
  line(3, '333.33', '0', null),
  line(4, '10.00', '0', null),
  line(5, '40.00', '0', 10),
  line(6, '0', '0.10', null),
];

const find = (rows: ReportRow[], id: string): ReportRow | undefined => {
  for (const r of rows) {
    if (r.id === id) return r;
    const hit = find(r.children ?? [], id);
    if (hit) return hit;
  }
  return undefined;
};

const columns = [
  { key: 'contact_10', label: 'C10', drill: { contactIds: [10] } },
  { key: 'contact_11', label: 'C11', drill: { contactIds: [11] } },
  { key: 'not_specified', label: 'Not specified' },
];

const build = (showRows?: 'active' | 'all') => {
  const map = new Map(ACCOUNTS.map((a) => [a.id, a]));
  const sums = sumByAccountAndColumn(ROWS, map, (r) =>
    r.contactId ? `contact_${r.contactId}` : 'not_specified',
  );
  return buildPnlColumns(ACCOUNTS, sums, {
    columns,
    showRows,
    drill: { fromDate: '2026-12-01', toDate: '2026-12-31', basis: 'accrual' },
  });
};

describe('C3 P&L column projection', () => {
  it('signs by normal balance and adds columns to the total', () => {
    const { rows } = build();
    const income = find(rows, 'INCOME')!;
    expect(income.cells).toMatchObject({
      contact_10: 1800,
      contact_11: 115.3,
      not_specified: 0,
      total: 1915.3,
    });
    const net = find(rows, 'NET_INCOME')!;
    // 1915.30 - 312.50 - (333.33 + 10 + 40) + 0.10
    expect(net.cells.total).toBe(1219.57);
    expect(net.rowType).toBe('grand_total');
    expect(net.cells.contact_10).toBe(1760);
    expect(net.cells.not_specified).toBe(-655.73);
  });

  it('rolls sub-accounts into the parent and lists the parent own amount', () => {
    const { rows } = build();
    const office = find(rows, 'account_4')!;
    expect(office.cells.total).toBe(50);
    expect(office.children?.map((c) => c.id)).toEqual([
      'account_4_own',
      'account_5',
    ]);
    expect(find(rows, 'account_4_own')!.cells.total).toBe(10);
    expect(office.drill?.total.accountIds).toEqual([4, 5]);
    expect(find(rows, 'account_4_own')!.drill?.total.accountIds).toEqual([4]);
  });

  it('carries the column filter into each drill-down', () => {
    const { rows } = build();
    const sales = find(rows, 'account_1')!;
    expect(sales.drill?.contact_10).toEqual({
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      basis: 'accrual',
      accountIds: [1],
      contactIds: [10],
    });
    expect(sales.drill?.total.contactIds).toBeUndefined();
  });

  it('every row: option columns sum to Total', () => {
    const { rows } = build('all');
    const walk = (list: ReportRow[]) =>
      list.forEach((r) => {
        const parts =
          Number(r.cells.contact_10) +
          Number(r.cells.contact_11) +
          Number(r.cells.not_specified);
        expect(Math.round(parts * 100)).toBe(
          Math.round(Number(r.cells.total) * 100),
        );
        walk(r.children ?? []);
      });
    walk(rows);
  });

  it('hides zero accounts unless all rows are requested', () => {
    const extra = [...ACCOUNTS, acc(7, 'Unused', 'expense', 'debit')];
    const sums = sumByAccountAndColumn(
      ROWS,
      new Map(extra.map((a) => [a.id, a])),
      () => 'not_specified',
    );
    const active = buildPnlColumns(extra, sums, {
      columns: [{ key: 'not_specified', label: 'x' }],
    });
    expect(find(active.rows, 'account_7')).toBeUndefined();
    const all = buildPnlColumns(extra, sums, {
      columns: [{ key: 'not_specified', label: 'x' }],
      showRows: 'all',
    });
    expect(find(all.rows, 'account_7')).toBeDefined();
  });
});
