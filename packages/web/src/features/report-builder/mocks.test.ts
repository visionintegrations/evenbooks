import { beforeEach, describe, expect, it } from 'vitest';
import { reportsMock, resetReportsMock } from '@/mocks/reports';
import { reportBuilderSample, runSample } from './mocks';
import type { ReportSpec } from './types';

const base: ReportSpec = {
  source: 'transactions',
  columns: ['date', 'num', 'contact', 'amount'],
  filters: [],
  groupBy: [],
  sort: [],
  pivot: null,
  detail: true,
};

describe('report builder sample runner', () => {
  beforeEach(() => resetReportsMock());

  it('groups with subtotals that add up to the grand total, and links invoices', () => {
    const t = runSample({ ...base, groupBy: ['transaction_type'] });
    const sections = t.rows.filter((r) => r.kind === 'section');
    expect(sections.map((s) => s.cells.date)).toEqual(['Expense', 'Invoice']);
    const subtotals = sections.map((s) => s.children?.find((c) => c.kind === 'total')?.cells.amount);
    expect(subtotals).toEqual([120.5, 750]);
    expect(t.rows.at(-1)?.cells.amount).toBe(870.5);
    const invoice = sections[1]?.children?.find((c) => c.kind === 'data');
    expect(invoice?.link).toEqual({ referenceType: 'SaleInvoice', referenceId: 'inv1030' });
  });

  it('applies filters and keeps pivot row and column totals equal', () => {
    const filtered = runSample({
      ...base,
      filters: [{ field: 'transaction_type', op: 'eq', value: 'Invoice' }],
    });
    expect(filtered.rows.filter((r) => r.kind === 'data')).toHaveLength(2);
    const p = runSample({
      ...base,
      pivot: { rowField: 'account', columnField: 'month', measure: 'amount', aggregate: 'sum' },
    });
    const total = p.rows.at(-1)!;
    const colSum = p.columns
      .filter((c) => c.key.startsWith('p_'))
      .reduce((a, c) => a + Number(total.cells[c.key]), 0);
    expect(colSum).toBe(total.cells.total);
    const rowSum = p.rows.filter((r) => r.kind === 'data').reduce((a, r) => a + Number(r.cells.total), 0);
    expect(rowSum).toBe(total.cells.total);
  });

  it('saves into the shared custom-report list and reopens with its group and sharing', async () => {
    const saved = await reportBuilderSample.save({ name: 'By type', groupId: 1, shared: false, spec: base });
    const list = await reportsMock.savedReports();
    expect(list.map((r) => [r.name, r.reportType])).toEqual([['By type', 'custom']]);
    const again = await reportBuilderSample.getSaved(saved.id);
    expect(again).toMatchObject({ name: 'By type', groupId: 1, shared: false, spec: base });
  });

  it('exports the preview as CSV in sample mode', async () => {
    const blob = await reportBuilderSample.exportFile({ ...base, title: 'Sample' }, 'csv');
    // jsdom's Blob has no text(): read it the browser way.
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    expect(text).toContain('Date,Num,Name,Amount');
    expect(text).toContain('TOTAL');
  });
});
