import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { TieOutError, type TieOutLine, type TieOutRun } from '@/data/engine/tieOut';
import {
  badge,
  formatDecimal,
  groupBySection,
  isMappable,
  issueCount,
  linesForTab,
  matchRuleLabel,
  periodText,
  plStartsBeforeConversion,
  prefillDates,
  runErrorView,
  setupProblems,
  tabCounts,
} from './tie-out-logic';

const line = (over: Partial<TieOutLine>): TieOutLine => ({
  qboKey: over.qboKey ?? 'k',
  qboLabel: 'Line',
  section: 'Assets',
  kind: 'line',
  accountId: 1,
  contactId: null,
  evenbooksLabel: 'Line',
  matchRule: 'name',
  qbo: ['10.00'],
  evenbooks: ['10.00'],
  diff: ['0.00'],
  status: 'match',
  notes: [],
  ...over,
});

const counts = { lines: 0, matched: 0, differences: 0, unmatchedQbo: 0, unmatchedEvenbooks: 0 };

function run(over: Partial<TieOutRun> = {}): TieOutRun {
  return {
    id: 1,
    fileName: 'tb.csv',
    createdAt: '2026-12-13T10:00:00Z',
    file: {
      company: 'Co',
      title: 'Trial Balance',
      dateLine: 'As of Dec 31, 2025',
      fromDate: null,
      toDate: '2025-12-31',
      basis: 'accrual',
    },
    report: 'trial-balance',
    fromDate: null,
    toDate: '2025-12-31',
    basis: 'accrual',
    columns: ['Debit', 'Credit'],
    ties: true,
    lines: [],
    totals: [],
    unmatchedQbo: [],
    unmatchedEvenbooks: [],
    counts,
    warnings: [],
    ...over,
  };
}

describe('date prefill and P&L warning', () => {
  it('prefills from the conversion date (as-of, and a year-to-date range for P&L)', () => {
    expect(prefillDates('2025-06-30', '2026-12-13')).toEqual({
      asOf: '2025-06-30',
      fromDate: '2025-01-01',
      toDate: '2025-06-30',
    });
  });

  it('falls back to today without a conversion date', () => {
    expect(prefillDates(null, '2026-12-13')).toEqual({
      asOf: '2026-12-13',
      fromDate: '2026-01-01',
      toDate: '2026-12-13',
    });
  });

  it('warns when a P&L starts on or before the conversion date', () => {
    expect(plStartsBeforeConversion('2025-01-01', '2025-06-30')).toBe(true);
    expect(plStartsBeforeConversion('2025-06-30', '2025-06-30')).toBe(true);
    expect(plStartsBeforeConversion('2025-07-01', '2025-06-30')).toBe(false);
    expect(plStartsBeforeConversion('2025-01-01', null)).toBe(false);
  });
});

describe('setupProblems', () => {
  const dates = { asOf: '2025-12-31', fromDate: '2025-01-01', toDate: '2025-12-31' };
  const file = { name: 'tb.xlsx', size: 100 };

  it('accepts a complete form', () => {
    expect(setupProblems({ report: 'trial-balance', dates, file })).toEqual([]);
    expect(setupProblems({ report: 'profit-loss', dates, file })).toEqual([]);
  });

  it('needs a file of the right type and size', () => {
    expect(setupProblems({ report: 'trial-balance', dates, file: null })).toEqual([
      'Choose the exported file.',
    ]);
    expect(setupProblems({ report: 'trial-balance', dates, file: { name: 'tb.pdf', size: 1 } })).toEqual([
      'Upload a .csv or .xlsx file.',
    ]);
    expect(
      setupProblems({ report: 'trial-balance', dates, file: { name: 'tb.csv', size: 11 * 1024 * 1024 } }),
    ).toEqual(['The file is larger than 10 MB.']);
  });

  it('checks the dates for the report kind', () => {
    expect(setupProblems({ report: 'balance-sheet', dates: { ...dates, asOf: '' }, file })).toEqual([
      'Enter the report date.',
    ]);
    expect(
      setupProblems({ report: 'profit-loss', dates: { ...dates, fromDate: '2026-01-01' }, file }),
    ).toEqual(['The start date is after the end date.']);
  });
});

describe('tabs and grouping', () => {
  const r = run({
    ties: false,
    lines: [
      line({ qboKey: 'a', section: 'Assets' }),
      line({ qboKey: 'b', section: 'Liabilities', status: 'diff', diff: ['0.01'] }),
      line({ qboKey: 'c', section: 'Assets' }),
    ],
    unmatchedQbo: [line({ qboKey: 'd', section: 'Equity', status: 'unmatched', accountId: null })],
    unmatchedEvenbooks: [{ accountId: 9, contactId: null, label: 'Spare', evenbooks: ['5.00'] }],
    counts: { ...counts, differences: 1 },
  });

  it('filters lines by tab', () => {
    expect(linesForTab(r, 'all').map((l) => l.qboKey)).toEqual(['a', 'b', 'c', 'd']);
    expect(linesForTab(r, 'differences').map((l) => l.qboKey)).toEqual(['b']);
    expect(linesForTab(r, 'unmatched').map((l) => l.qboKey)).toEqual(['d']);
  });

  it('groups by section in order of first appearance', () => {
    const groups = groupBySection(linesForTab(r, 'all'));
    expect(groups.map((g) => g.section)).toEqual(['Assets', 'Liabilities', 'Equity']);
    expect(groups[0]!.lines.map((l) => l.qboKey)).toEqual(['a', 'c']);
  });

  it('puts lines with no section under Other', () => {
    expect(groupBySection([line({ section: '' })])[0]!.section).toBe('Other');
  });

  it('counts each tab', () => {
    expect(tabCounts(r)).toEqual({ all: 4, differences: 1, unmatched: 2 });
  });

  it('only plain unmatched lines are mappable', () => {
    expect(isMappable(r.unmatchedQbo[0]!)).toBe(true);
    expect(isMappable(line({ status: 'unmatched', kind: 'total' }))).toBe(false);
    expect(isMappable(line({ status: 'match' }))).toBe(false);
  });
});

describe('badge', () => {
  it('says it ties to the cent', () => {
    expect(badge(run())).toEqual({ text: 'Ties to the cent', tone: 'positive' });
  });

  it('counts differences and unmatched lines with an amount', () => {
    const r = run({
      ties: false,
      counts: { ...counts, differences: 2 },
      unmatchedQbo: [
        line({ status: 'unmatched', qbo: ['3.00'] }),
        line({ status: 'unmatched', qbo: ['0.00'] }),
      ],
      unmatchedEvenbooks: [{ accountId: 1, contactId: null, label: 'X', evenbooks: ['1.00'] }],
    });
    expect(issueCount(r)).toBe(4);
    expect(badge(r)).toEqual({ text: '4 differences', tone: 'danger' });
  });

  it('uses the singular for one', () => {
    expect(badge(run({ ties: false, counts: { ...counts, differences: 1 } })).text).toBe('1 difference');
  });

  it('does not claim a tie when only a warning fails it', () => {
    expect(badge(run({ ties: false })).text).toBe('Does not tie');
  });
});

describe('formatDecimal', () => {
  it('groups thousands and pads cents without float maths', () => {
    expect(formatDecimal('1234567.5')).toBe('1,234,567.50');
    expect(formatDecimal('-1234.56')).toBe('-1,234.56');
    expect(formatDecimal('0.01')).toBe('0.01');
    expect(formatDecimal('-0.00')).toBe('0.00');
    expect(formatDecimal('12')).toBe('12.00');
    expect(formatDecimal('90071992547409931.99')).toBe('90,071,992,547,409,931.99');
    expect(formatDecimal('0.125')).toBe('0.125');
    expect(formatDecimal(null)).toBe('');
    expect(formatDecimal('n/a')).toBe('n/a');
  });
});

describe('labels', () => {
  it('names match rules in our own words', () => {
    expect(matchRuleLabel('external-id')).toBe('Imported link');
    expect(matchRuleLabel(null)).toBe('—');
  });

  it('describes the period', () => {
    const fmt = (iso: string) => iso;
    expect(periodText({ report: 'balance-sheet', fromDate: null, toDate: '2025-12-31' }, fmt)).toBe(
      'As of 2025-12-31',
    );
    expect(periodText({ report: 'profit-loss', fromDate: '2026-01-01', toDate: '2026-03-31' }, fmt)).toBe(
      '2026-01-01 – 2026-03-31',
    );
  });
});

describe('runErrorView', () => {
  const tieErr = (code: string, payload: unknown = null, status = 400) =>
    new TieOutError(new ApiError('engine text', status, [code]), code, payload);

  it('asks to confirm when the file dates differ', () => {
    const view = runErrorView(
      tieErr('TIEOUT_DATES_MISMATCH', {
        file: { fromDate: '2025-01-01', toDate: '2025-12-31' },
        chosen: { fromDate: null, toDate: '2025-06-30' },
      }),
    );
    expect(view).toEqual({
      kind: 'confirm-dates',
      fileDates: { fromDate: '2025-01-01', toDate: '2025-12-31' },
      chosenDates: { fromDate: null, toDate: '2025-06-30' },
    });
  });

  it('maps known codes to our own messages, with bad rows', () => {
    const view = runErrorView(tieErr('TIEOUT_BAD_AMOUNT', { rows: [{ row: 7, message: 'Not a number' }] }));
    expect(view).toEqual({
      kind: 'message',
      text: 'Some amounts in the file could not be read.',
      rows: [{ row: 7, message: 'Not a number' }],
    });
    for (const code of [
      'TIEOUT_REPORT_TYPE_MISMATCH',
      'TIEOUT_MULTI_COLUMN_UNSUPPORTED',
      'TIEOUT_COLUMNS_MISSING',
      'TIEOUT_FILE_TOO_LARGE',
      'TIEOUT_FILE_INVALID',
      'TIEOUT_DATES_REQUIRED',
      'TIEOUT_BUSY',
    ]) {
      const v = runErrorView(tieErr(code, null, code === 'TIEOUT_BUSY' ? 409 : 400));
      expect(v.kind).toBe('message');
      if (v.kind === 'message') expect(v.text).not.toBe('engine text');
    }
  });

  it('falls back to the engine message for unknown codes and other errors', () => {
    expect(runErrorView(tieErr('SOMETHING_NEW'))).toEqual({ kind: 'message', text: 'engine text', rows: [] });
    expect(runErrorView(new Error('boom'))).toEqual({ kind: 'message', text: 'boom', rows: [] });
  });
});
