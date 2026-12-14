/**
 * MOCK DATA. Reports for demo sessions: the sample Profit and Loss through the generic viewer, an empty "Sample
 * data" table for every other report, and saved reports kept in memory.
 */
import type { DataSource } from '@/data/source';
import type { SavedReport } from '@/data/types';
import type { ReportRow, ReportTable } from '@/features/reports/report-model';
import { mapSalesTaxLiability } from '@/data/engine/reports';
import { mockOpenPurchaseOrders } from './purchase-orders';
import { PNL_SECTIONS, type PnlAccountRow } from './fixtures/profit-and-loss';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

// Fixture amounts are integer cents: sum them as BigInt (exact; BigInt() rejects a fractional cent) and divide
// only for display.
const units = (cents: bigint) => Number(cents) / 100;
const total = (rows: PnlAccountRow[]): bigint =>
  rows.reduce((s, r) => s + BigInt(r.current) + total(r.children ?? []), 0n);

function accountRow(r: PnlAccountRow, path: string): ReportRow {
  const id = `${path}/${r.account}`;
  if (!r.children?.length)
    return { id, kind: 'data', cells: { name: r.account, total: units(BigInt(r.current)) } };
  return {
    id,
    kind: 'section',
    cells: { name: r.account, total: null },
    children: [
      ...r.children.map((c) => accountRow(c, id)),
      { id: `${id}/total`, kind: 'total', cells: { name: `Total ${r.account}`, total: units(total([r])) } },
    ],
  };
}

export function samplePnl(title: string): ReportTable {
  const sec = (id: string) => PNL_SECTIONS.find((s) => s.id === id);
  const sum = (id: string) => total(sec(id)?.rows ?? []);
  const section = (id: string): ReportRow[] => {
    const s = sec(id);
    if (!s) return [];
    return [
      {
        id,
        kind: 'section',
        cells: { name: s.title, total: null },
        children: [
          ...s.rows.map((r) => accountRow(r, id)),
          { id: `${id}/total`, kind: 'total', cells: { name: `Total ${s.title}`, total: units(sum(id)) } },
        ],
      },
    ];
  };
  const gross = sum('income') - sum('cogs');
  const operating = gross - sum('expenses');
  const otherNet = sum('other_income') - sum('other_expenses');
  return {
    title,
    sample: true,
    columns: [
      { key: 'name', label: '', type: 'text' },
      { key: 'total', label: 'Total', type: 'money' },
    ],
    rows: [
      ...section('income'),
      ...section('cogs'),
      { id: 'gross', kind: 'total', cells: { name: 'Gross Profit', total: units(gross) } },
      ...section('expenses'),
      { id: 'operating', kind: 'total', cells: { name: 'Net Operating Income', total: units(operating) } },
      ...section('other_income'),
      ...section('other_expenses'),
      { id: 'net-other', kind: 'total', cells: { name: 'Net Other Income', total: units(otherNet) } },
      { id: 'net', kind: 'grand_total', cells: { name: 'Net Income', total: units(operating + otherNet) } },
    ],
  };
}

/** Sample liability in the C2 response shape (camelised); invented agencies, amounts tie out. */
const SAMPLE_SALES_TAX = {
  fromDate: '2026-10-01',
  toDate: '2026-12-31',
  basis: 'accrual',
  agencyId: null,
  agencies: [
    {
      agencyId: 1,
      agencyName: 'State Revenue Dept (sample)',
      collected: 62.5,
      adjusted: 0,
      paid: 62.5,
      owed: 0,
      rates: [{ taxRateId: 10, name: 'State', rate: 6.25, collected: 62.5 }],
    },
    {
      agencyId: 2,
      agencyName: 'County Tax Office (sample)',
      collected: 15,
      adjusted: 4,
      paid: 0,
      owed: 19,
      rates: [{ taxRateId: 11, name: 'County', rate: 1.5, collected: 15 }],
    },
  ],
  unassigned: { collected: 0, other: 0, owed: 0, rates: [] },
  totals: { collected: 77.5, adjusted: 4, paid: 62.5, owed: 19 },
  ledgerBalance: 19,
};

let saved: SavedReport[] = [];
let seq = 1;

export function resetReportsMock(): void {
  saved = [];
  seq = 1;
}

export const reportsMock: Pick<DataSource, 'report' | 'savedReports' | 'saveReport' | 'deleteReport'> = {
  report: (key, title, params) =>
    latency(
      key === 'profit-and-loss'
        ? samplePnl(title)
        : key === 'open-purchase-orders'
          ? mockOpenPurchaseOrders(title, params)
          : key === 'sales-tax-liability'
            ? { ...mapSalesTaxLiability(SAMPLE_SALES_TAX, title), sample: true }
            : {
                title,
                sample: true,
                notice: 'Sample data has no figures for this report. Sign in to a company to run it.',
                columns: [
                  { key: 'name', label: '', type: 'text' },
                  { key: 'total', label: 'Total', type: 'money' },
                ],
                rows: [],
              },
    ),
  savedReports: () => latency([...saved].sort((a, b) => a.name.localeCompare(b.name))),
  saveReport: (id, input) => {
    const name = input.name.replace(/\s+/g, ' ').trim();
    if (saved.some((r) => r.name.toLowerCase() === name.toLowerCase() && r.id !== id)) {
      return Promise.reject(new Error('A custom report with this name already exists.'));
    }
    if (id) {
      saved = saved.map((r) => (r.id === id ? { ...r, ...input, name } : r));
      return latency({ id });
    }
    const row: SavedReport = { id: `sr${seq++}`, ...input, name, createdAt: new Date().toISOString() };
    saved = [...saved, row];
    return latency({ id: row.id });
  },
  deleteReport: (id) => {
    saved = saved.filter((r) => r.id !== id);
    return latency(undefined);
  },
};
