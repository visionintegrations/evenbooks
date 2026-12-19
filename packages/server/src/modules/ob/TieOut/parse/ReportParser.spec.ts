import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import {
  MAX_CELL_CHARS,
  MAX_PARSED_CHARS,
  detectReportType,
  parseDateLine,
  parseReport,
  splitAccountNumber,
} from './ReportParser';
import { TieOutReport } from '../TieOut.types';

const fixture = (name: string) =>
  readFileSync(join(__dirname, '__fixtures__', name));

/** The same report as an .xlsx: amounts become numeric cells, indents stay as leading spaces. */
const asXlsx = (csv: Buffer): Buffer => {
  const wb = XLSX.read(csv.toString('utf8'), { type: 'string', raw: true });
  const rows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {
    header: 1,
    raw: true,
    defval: '',
    blankrows: true,
  });
  const out = rows.map((r, i) =>
    r.map((c, j) => {
      const t = String(c);
      if (i > 4 && j > 0 && /^[$(\-\d]/.test(t)) {
        const n = Number(t.replace(/[$,()]/g, '').replace(/-$/, ''));
        const neg = /^\(|^-|-$/.test(t.replace('$', ''));
        return Number.isFinite(n) ? (neg ? -n : n) : c;
      }
      return c;
    }),
  );
  const sheet = XLSX.utils.aoa_to_sheet(out);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Report');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
};

const csv = (lines: string[]) => Buffer.from(lines.join('\n'), 'utf8');
const lineOf = (r: ReturnType<typeof parseReport>, label: string) =>
  r.lines.find((l) => l.label === label);

const errorCode = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('M3 report parser: title block', () => {
  it('detects the report type from our keyword list', () => {
    expect(detectReportType('Profit and Loss')).toBe('profit-loss');
    expect(detectReportType('Profit & Loss')).toBe('profit-loss');
    expect(detectReportType('Balance Sheet')).toBe('balance-sheet');
    expect(detectReportType('Trial Balance')).toBe('trial-balance');
    expect(detectReportType('A/R Aging Summary')).toBe('ar-aging');
    expect(detectReportType('AP Aging Summary')).toBe('ap-aging');
    expect(detectReportType('Sample Bakery Co.')).toBeNull();
  });

  it('parses date lines', () => {
    expect(parseDateLine('As of December 31, 2025')).toEqual({
      from: null,
      to: '2025-12-31',
    });
    expect(parseDateLine('January 1 - March 31, 2026')).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
    });
    expect(parseDateLine('December 1, 2025 - January 31, 2026')).toEqual({
      from: '2025-12-01',
      to: '2026-01-31',
    });
    expect(parseDateLine('01/01/2026 - 03/31/2026')).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
    });
    expect(parseDateLine('February 2024')).toEqual({
      from: '2024-02-01',
      to: '2024-02-29',
    });
    expect(parseDateLine('As of Feb 30, 2026')).toBeNull();
    expect(parseDateLine('All Dates')).toBeNull();
  });

  it('splits account numbers only in the two label forms', () => {
    expect(splitAccountNumber('4000 Bread Sales')).toEqual({
      name: 'Bread Sales',
      number: '4000',
    });
    expect(splitAccountNumber('Catering Income (4100)')).toEqual({
      name: 'Catering Income',
      number: '4100',
    });
    expect(splitAccountNumber('Rent')).toEqual({ name: 'Rent', number: null });
  });
});

describe.each([
  ['csv', (b: Buffer) => b],
  ['xlsx', asXlsx],
])('M3 report parser (%s)', (_kind, toFile) => {
  it('parses a profit and loss with sections, totals, parents and negatives', () => {
    const r = parseReport(
      'profit-loss',
      toFile(fixture('profit_and_loss.csv')),
    );
    expect(r.title).toBe('Profit and Loss');
    expect(r.company).toBe('Sample Bakery Co.');
    expect([r.fromDate, r.toDate]).toEqual(['2026-01-01', '2026-03-31']);
    expect(r.basis).toBe('accrual');
    const bread = lineOf(r, '4000 Bread Sales');
    expect(bread).toMatchObject({
      number: '4000',
      name: 'Bread Sales',
      cents: ['1250000'],
      kind: 'line',
      sections: ['Income'],
    });
    expect(lineOf(r, 'Catering Income (4100)')?.cents).toEqual(['325050']);
    // Parent with its own amount, and a child, both resolve under the parent.
    const own = r.lines.filter(
      (l) => l.label === 'Wholesale' && l.kind === 'line',
    );
    expect(own).toHaveLength(1);
    expect(own[0].candidates).toContain('Wholesale');
    expect(own[0].candidates).not.toContain('Wholesale:Wholesale');
    expect(lineOf(r, 'Cafe Accounts')?.candidates).toContain(
      'Wholesale:Cafe Accounts',
    );
    expect(lineOf(r, 'Refunds Issued')?.cents).toEqual(['-5000']);
    expect(lineOf(r, 'Bank Fees')?.cents).toEqual(['-2500']);
    expect(lineOf(r, 'Total Wholesale')).toMatchObject({
      kind: 'total',
      totalKey: null,
    });
    expect(lineOf(r, 'Total Income')).toMatchObject({
      kind: 'total',
      totalKey: 'income',
      cents: ['1675050'],
    });
    expect(lineOf(r, 'Gross Profit')).toMatchObject({
      kind: 'computed',
      totalKey: 'gross_profit',
    });
    expect(lineOf(r, 'Net Income')).toMatchObject({
      kind: 'computed',
      totalKey: 'net_income',
      cents: ['918800'],
    });
    expect(lineOf(r, 'Rent')?.sections).toEqual(['Expenses']);
  });

  it('parses a balance sheet with nested sections', () => {
    const r = parseReport(
      'balance-sheet',
      toFile(fixture('balance_sheet.csv')),
    );
    expect([r.fromDate, r.toDate]).toEqual([null, '2026-03-31']);
    expect(lineOf(r, 'Operating Checking')?.sections).toEqual([
      'ASSETS',
      'Current Assets',
      'Bank Accounts',
    ]);
    expect(lineOf(r, 'Accumulated Depreciation')?.candidates).toContain(
      'Ovens:Accumulated Depreciation',
    );
    expect(lineOf(r, 'Accumulated Depreciation')?.cents).toEqual(['-250000']);
    expect(lineOf(r, 'TOTAL ASSETS')?.totalKey).toBe('assets');
    expect(lineOf(r, 'TOTAL LIABILITIES AND EQUITY')?.totalKey).toBe(
      'liabilities_equity',
    );
    expect(lineOf(r, 'Net Income')).toMatchObject({
      kind: 'computed',
      totalKey: 'net_income',
    });
    expect(lineOf(r, 'Opening Balance Equity')?.sections).toEqual([
      'LIABILITIES AND EQUITY',
      'Equity',
    ]);
  });

  it('parses a trial balance with colon paths and the cash basis footer', () => {
    const r = parseReport(
      'trial-balance',
      toFile(fixture('trial_balance.csv')),
    );
    expect(r.basis).toBe('cash');
    expect(lineOf(r, 'Ovens:Accumulated Depreciation')).toMatchObject({
      cents: ['0', '250000'],
    });
    expect(lineOf(r, 'Operating Checking')?.cents).toEqual(['800000', '0']);
    expect(lineOf(r, 'TOTAL')).toMatchObject({
      kind: 'total',
      totalKey: 'total',
      cents: ['2150000', '2150000'],
    });
  });

  it('parses aging summaries with sub-customers', () => {
    const r = parseReport('ar-aging', toFile(fixture('ar_aging.csv')));
    expect(lineOf(r, 'Hilltop Diner')?.cents).toEqual([
      '0',
      '75000',
      '25000',
      '0',
      '0',
      '100000',
    ]);
    expect(lineOf(r, 'Riverside Hotel Banquets')?.candidates[0]).toBe(
      'Riverside Hotel:Riverside Hotel Banquets',
    );
    expect(lineOf(r, 'TOTAL')?.cents).toEqual([
      '50000',
      '75000',
      '25000',
      '30000',
      '20000',
      '200000',
    ]);
    const ap = parseReport('ap-aging', toFile(fixture('ap_aging.csv')));
    expect(ap.lines.filter((l) => l.kind === 'line')).toHaveLength(2);
  });
});

describe('M3 report parser: rejections', () => {
  it('rejects a file for another report', () => {
    expect(
      errorCode(() =>
        parseReport('balance-sheet', fixture('profit_and_loss.csv')),
      ),
    ).toBe('TIEOUT_REPORT_TYPE_MISMATCH');
  });

  it('reports a type mismatch, not a header error, when the header does not fit the picked report', () => {
    // A trial balance's Debit/Credit header looks like a multi-column P&L/BS header.
    expect(
      errorCode(() =>
        parseReport('balance-sheet', fixture('trial_balance.csv')),
      ),
    ).toBe('TIEOUT_REPORT_TYPE_MISMATCH');
    expect(
      errorCode(() =>
        parseReport('trial-balance', fixture('profit_and_loss.csv')),
      ),
    ).toBe('TIEOUT_REPORT_TYPE_MISMATCH');
  });

  it('rejects multi-column P&L / BS exports', () => {
    const file = csv([
      'Sample Bakery Co.',
      'Profit and Loss',
      'January - March, 2026',
      '',
      ',Jan 2026,Feb 2026,Total',
      'Rent,1.00,2.00,3.00',
    ]);
    expect(errorCode(() => parseReport('profit-loss', file))).toBe(
      'TIEOUT_MULTI_COLUMN_UNSUPPORTED',
    );
  });

  it('rejects malformed and over-precise amounts, including formula-looking cells', () => {
    for (const bad of ['12.345', 'twelve', '=1+1']) {
      const file = csv([
        'Sample Bakery Co.',
        'Trial Balance',
        'As of March 31, 2026',
        '',
        ',Debit,Credit',
        `Rent,${bad},`,
      ]);
      expect(errorCode(() => parseReport('trial-balance', file))).toBe(
        'TIEOUT_BAD_AMOUNT',
      );
    }
  });

  it('keeps formula-looking labels as text', () => {
    const file = csv([
      'Sample Bakery Co.',
      'Trial Balance',
      'As of March 31, 2026',
      '',
      ',Debit,Credit',
      '=HYPERLINK("x"),1.00,',
    ]);
    expect(parseReport('trial-balance', file).lines[0].label).toBe(
      '=HYPERLINK("x")',
    );
  });

  it('requires the aging and trial balance columns', () => {
    const file = csv([
      'Sample Bakery Co.',
      'A/R Aging Summary',
      'As of March 31, 2026',
      '',
      ',Current,Total',
      'X,1.00,1.00',
    ]);
    expect(errorCode(() => parseReport('ar-aging', file))).toBe(
      'TIEOUT_COLUMNS_MISSING',
    );
    const tb = csv([
      'Sample Bakery Co.',
      'Trial Balance',
      '',
      ',Amount',
      'X,1.00',
    ]);
    expect(errorCode(() => parseReport('trial-balance', tb))).toBe(
      'TIEOUT_COLUMNS_MISSING',
    );
  });

  it('maps upload limits to tie-out codes', () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 'a');
    expect(
      errorCode(() => parseReport('trial-balance' as TieOutReport, big)),
    ).toBe('TIEOUT_FILE_TOO_LARGE');
  });

  it('caps nesting depth', () => {
    const rows = [
      'Sample Bakery Co.',
      'Balance Sheet',
      'As of March 31, 2026',
      '',
      ',Total',
    ];
    for (let i = 0; i < 22; i++) rows.push(`${' '.repeat(i)}Level ${i},`);
    rows.push(`${' '.repeat(22)}Leaf,1.00`);
    expect(errorCode(() => parseReport('balance-sheet', csv(rows)))).toBe(
      'TIEOUT_FILE_INVALID',
    );
  });
});

describe('M3 report parser: output size bounds', () => {
  const nested = (label: string, heading = 'Assets') =>
    csv([
      'Sample Bakery Co.',
      'Balance Sheet',
      'As of March 31, 2026',
      '',
      ',Total',
      heading + ',',
      ` ${label},1.00`,
      `Total ${heading},1.00`,
    ]);

  it('rejects a label cell over the limit', () => {
    expect(MAX_CELL_CHARS).toBe(500);
    expect(
      errorCode(() =>
        parseReport('balance-sheet', nested('x'.repeat(MAX_CELL_CHARS + 1))),
      ),
    ).toBe('TIEOUT_FILE_INVALID');
  });

  it('rejects a section heading over the limit', () => {
    expect(
      errorCode(() =>
        parseReport(
          'balance-sheet',
          nested('Checking', 'H'.repeat(MAX_CELL_CHARS + 1)),
        ),
      ),
    ).toBe('TIEOUT_FILE_INVALID');
  });

  it('accepts cells exactly at the limit', () => {
    const label = 'y'.repeat(MAX_CELL_CHARS);
    const parsed = parseReport('balance-sheet', nested(label));
    expect(lineOf(parsed, label)?.candidates).toContain(`Assets:${label}`);
  });

  it('rejects output that passes the cumulative budget, inside the row loop', () => {
    expect(MAX_PARSED_CHARS).toBe(20_000_000);
    const rows = [
      'Sample Bakery Co.',
      'Balance Sheet',
      'As of March 31, 2026',
      '',
      ',Total',
    ];
    for (let i = 0; i < 5; i++)
      rows.push(`${' '.repeat(i)}${'S'.repeat(400)}${i},`);
    for (let i = 0; i < 50; i++) rows.push(`${' '.repeat(5)}Leaf ${i},1.00`);
    const input = csv(rows);
    // Normal budget: parses fine.
    expect(parseReport('balance-sheet', input).lines.length).toBe(50);
    // A lowered budget trips part-way through the rows.
    expect(
      errorCode(() =>
        parseReport('balance-sheet', input, { maxParsedChars: 10_000 }),
      ),
    ).toBe('TIEOUT_FILE_INVALID');
  });
});

describe('M3 report parser: hostile title rows', () => {
  const huge = 'ar '.repeat(333_334).slice(0, 1_000_000);

  it('detects or rejects a 1,000,000-character title row quickly', () => {
    expect(huge.length).toBe(1_000_000);
    const started = Date.now();
    expect(detectReportType(huge)).toBeNull();
    expect(detectReportType(huge + ' aging')).toBeNull();
    expect(parseDateLine(huge)).toBeNull();
    expect(
      parseDateLine(' '.repeat(500_000) + 'to' + ' '.repeat(500_000)),
    ).toBeNull();
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('still detects a normal aging title within the bounded window', () => {
    expect(detectReportType('A/R Aging Summary')).toBe('ar-aging');
    expect(detectReportType('Accounts Payable Aging Summary')).toBe('ap-aging');
  });

  it('refuses an upload whose first line is huge, quickly', () => {
    const csv = Buffer.from(`"${huge}"\nTrial Balance\n\n,Debit,Credit\n`);
    const started = Date.now();
    expect(errorCode(() => parseReport('trial-balance', csv))).toBe(
      'TIEOUT_FILE_INVALID',
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });

  // Only the first line has a byte cap, so a huge title cell can still reach the parser below it.
  it('parses an upload whose title cell is huge without hanging', () => {
    const csv = Buffer.from(
      `Example Company\n"${huge}"\nTrial Balance\nAs of December 31, 2025\n\n,Debit,Credit\nChecking,100.00,\nEquity,,100.00\nTOTAL,100.00,100.00\n`,
    );
    const started = Date.now();
    const parsed = parseReport('trial-balance', csv);
    expect(parsed.title).toBe('Trial Balance');
    expect(parsed.toDate).toBe('2025-12-31');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
