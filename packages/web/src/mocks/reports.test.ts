import { describe, expect, it } from 'vitest';
import type { ReportRow } from '@/features/reports/report-model';
import { PNL_SECTIONS, type PnlAccountRow } from './fixtures/profit-and-loss';
import { samplePnl } from './reports';

const cents = (rows: PnlAccountRow[]): bigint =>
  rows.reduce((s, r) => s + BigInt(r.current) + cents(r.children ?? []), 0n);

const find = (rows: ReportRow[], id: string): ReportRow | undefined => {
  for (const r of rows) {
    if (r.id === id) return r;
    const hit = r.children ? find(r.children, id) : undefined;
    if (hit) return hit;
  }
  return undefined;
};

describe('samplePnl', () => {
  it('totals the fixture exactly (integer cents, no float drift)', () => {
    const sum = (id: string) => cents(PNL_SECTIONS.find((s) => s.id === id)?.rows ?? []);
    const net = sum('income') - sum('cogs') - sum('expenses') + sum('other_income') - sum('other_expenses');
    const table = samplePnl('Profit and Loss');
    expect(find(table.rows, 'net')?.cells.total).toBe(Number(net) / 100);
    expect(find(table.rows, 'income/total')?.cells.total).toBe(Number(sum('income')) / 100);
  });
});
