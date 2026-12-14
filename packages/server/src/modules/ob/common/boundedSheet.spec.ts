import * as XLSX from 'xlsx';
import {
  BoundedSheetError,
  type BoundedCsvOptions,
  MAX_CSV_COLUMNS,
  MAX_CSV_HEADER_BYTES,
  assertSheetBounds,
  detectCsvSeparator,
  readBoundedCsvSheet,
} from './boundedSheet';

const MAX_ROWS = 100;
const opts: BoundedCsvOptions = { maxRows: MAX_ROWS };

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof BoundedSheetError) return { reason: e.reason, max: e.max };
    throw e;
  }
  return null;
};

describe('readBoundedCsvSheet', () => {
  let readSpy: jest.SpyInstance;
  beforeEach(() => {
    readSpy = jest.spyOn(XLSX, 'read');
  });
  afterEach(() => readSpy.mockRestore());

  const refusedEarly = (content: string, o = opts) => {
    const err = errorOf(() => readBoundedCsvSheet(content, o));
    expect(readSpy).not.toHaveBeenCalled();
    return err;
  };
  const fields = (n: number, sep = ',') =>
    Array.from({ length: n }, (_, i) => `C${i}`).join(sep);

  it('exports the limits', () => {
    expect(MAX_CSV_COLUMNS).toBe(50);
    expect(MAX_CSV_HEADER_BYTES).toBe(8 * 1024);
  });

  it('returns rows and columns, from a string or a Buffer', () => {
    const csv = 'Date,Amount\n2026-12-01,1\n2026-12-02,2\n';
    for (const input of [csv, Buffer.from(csv, 'utf8')]) {
      const sheet = readBoundedCsvSheet(input, opts);
      expect(sheet.columns).toEqual(['Date', 'Amount']);
      expect(sheet.rows.map((r) => r.Amount)).toEqual(['1', '2']);
    }
  });

  it('passes the separator and the row limit to xlsx', () => {
    readBoundedCsvSheet('a;b\n1;2\n', opts);
    expect(readSpy.mock.calls[0][1]).toMatchObject({
      FS: ';',
      sheetRows: MAX_ROWS + 2,
    });
  });

  it('caps rows (a lone CR is a row break) with max = maxRows', () => {
    expect(refusedEarly('a\r'.repeat(MAX_ROWS + 2))).toEqual({
      reason: 'TOO_MANY_ROWS',
      max: MAX_ROWS,
    });
    expect(
      readBoundedCsvSheet('a\n' + '1\n'.repeat(MAX_ROWS), opts).rows,
    ).toHaveLength(MAX_ROWS);
  });

  it('caps columns on every record, for each separator', () => {
    for (const sep of [',', ';', '\t', '|']) {
      expect(refusedEarly(fields(MAX_CSV_COLUMNS + 1, sep) + '\n1\n')).toEqual({
        reason: 'TOO_MANY_COLUMNS',
        max: MAX_CSV_COLUMNS,
      });
      expect(
        refusedEarly(`h1${sep}h2\n` + `a${sep}`.repeat(MAX_CSV_COLUMNS + 1)),
      ).toMatchObject({ reason: 'TOO_MANY_COLUMNS' });
    }
    expect(
      refusedEarly(fields(6) + '\n', { maxRows: MAX_ROWS, maxColumns: 5 }),
    ).toEqual({ reason: 'TOO_MANY_COLUMNS', max: 5 });
  });

  it('caps total cells (reported as TOO_MANY_ROWS)', () => {
    const csv = fields(10) + '\n' + (fields(10) + '\n').repeat(5);
    expect(refusedEarly(csv, { maxRows: MAX_ROWS, maxCells: 50 })).toEqual({
      reason: 'TOO_MANY_ROWS',
      max: MAX_ROWS,
    });
  });

  it('refuses a long header line', () => {
    expect(
      refusedEarly('a,' + 'x'.repeat(MAX_CSV_HEADER_BYTES) + '\n1\n'),
    ).toMatchObject({ reason: 'FORMAT_UNKNOWN' });
  });

  it('keeps quoted newlines and separators inside one cell', () => {
    const sheet = readBoundedCsvSheet(
      'Desc,Amount\n"one\ntwo\r\nthree, ; |",1\n' +
        `"${','.repeat(MAX_CSV_COLUMNS * 2)}",2\n`,
      opts,
    );
    expect(sheet.rows).toHaveLength(2);
    // xlsx 0.20 keeps a CRLF inside a quoted cell as written (0.18 turned it into LF).
    expect(sheet.rows[0].Desc).toBe('one\ntwo\r\nthree, ; |');
  });

  it('counts the cells xlsx builds when a quote re-opens mid-record', () => {
    const csv = 'h\n"' + ('\n",' + ','.repeat(398) + ',"').repeat(200);
    expect(refusedEarly(csv)).toMatchObject({ reason: 'TOO_MANY_COLUMNS' });
  });

  it('honours one sep= hint for the four separators and strips it', () => {
    const sheet = readBoundedCsvSheet('sep=|\r\na|b\r\n1|2\r\n', opts);
    expect(sheet.columns).toEqual(['a', 'b']);
    expect(readSpy.mock.calls[0][0].toString('utf8').startsWith('a|b')).toBe(
      true,
    );
  });

  it('refuses stacked, malformed or unknown sep= lines', () => {
    for (const csv of [
      'sep=,\nsep=;\nh\n',
      'sep=ab\nh\n',
      'sep=a\nhab\n',
      '\uFEFFsep=;\n\uFEFFsep=|\nh\n',
    ]) {
      expect(refusedEarly(csv)).toMatchObject({ reason: 'FORMAT_UNKNOWN' });
    }
  });

  it('refuses first bytes that route to another xlsx reader', () => {
    for (const csv of [
      'ID;PWXL;N;E\nC;Y1;X1;K"D"\nE\n', // SYLK
      'ID\nC;Y1;X1;K"D"\nE\n', // bare SYLK ID
      '\n  <table><tr><td>x</td></tr></table>', // HTML
      'TABLE\n0,1\n"EXCEL"\n', // DIF
      '{\\rtf1 x}', // RTF
      'PK\u0003\u0004rest', // zip
      '\u00d0\u00cf\u0011\u00e0\u00a1\u00b1', // OLE
      '1,\n\n2026-12-01,X,1\n', // DBF
      'socialcalc:version:1.5\n', // SocialCalc
      '\t\u0001Date\n', // BIFF
      '\uFF0C<x/>\n', // XML
      'sep=,\n<table><tr><td>x', // sniff after the hint is removed
    ]) {
      expect(refusedEarly(csv)).toMatchObject({ reason: 'FORMAT_UNKNOWN' });
    }
  });

  it('still reads headers starting with ID or a digit', () => {
    expect(readBoundedCsvSheet('ID,Date\n7,x\n', opts).columns).toEqual([
      'ID',
      'Date',
    ]);
    expect(readBoundedCsvSheet('1099 Box,Date\n7,x\n', opts).columns).toEqual([
      '1099 Box',
      'Date',
    ]);
  });

  it('reads empty, blank and BOM-only input as an empty sheet (as before)', () => {
    for (const csv of ['', '   ', '\n\n\r\n', '\uFEFF']) {
      const sheet = readBoundedCsvSheet(csv, opts);
      // A blank line is a header of blank cells; the caller trims them away.
      expect(sheet.columns.every((c) => String(c).trim() === '')).toBe(true);
      expect(sheet.rows).toEqual([]);
    }
  });

  it('refuses a workbook with no sheet as FORMAT_UNKNOWN', () => {
    readSpy.mockReturnValue({ SheetNames: [], Sheets: {} });
    expect(errorOf(() => readBoundedCsvSheet('a,b\n1,2\n', opts))).toEqual({
      reason: 'FORMAT_UNKNOWN',
      max: undefined,
    });
  });

  it.each([
    ['maxRows', NaN],
    ['maxRows', Infinity],
    ['maxRows', 0],
    ['maxRows', -1],
    ['maxRows', 1.5],
    ['maxColumns', NaN],
    ['maxColumns', Infinity],
    ['maxCells', Number.MAX_SAFE_INTEGER + 2],
    ['maxCells', 0],
    ['maxHeaderBytes', NaN],
  ])('rejects %s = %p before reading', (name, value) => {
    const o = { maxRows: MAX_ROWS, [name]: value } as BoundedCsvOptions;
    expect(() => readBoundedCsvSheet('a\n1\n', o)).toThrow(RangeError);
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('requires maxRows', () => {
    expect(() => readBoundedCsvSheet('a\n', {} as BoundedCsvOptions)).toThrow(
      RangeError,
    );
  });

  it('maps an xlsx crash to FORMAT_UNKNOWN', () => {
    readSpy.mockImplementation(() => {
      throw new TypeError('boom');
    });
    expect(errorOf(() => readBoundedCsvSheet('a,b\n1,2\n', opts))).toEqual({
      reason: 'FORMAT_UNKNOWN',
      max: undefined,
    });
  });
});

describe('boundedSheet helpers', () => {
  it('detects the separator outside quoted fields, comma on a tie', () => {
    expect(detectCsvSeparator('"a; b";"c, d|e";f')).toBe(';');
    expect(detectCsvSeparator('a\tb\tc')).toBe('\t');
    expect(detectCsvSeparator('a,b;c')).toBe(',');
    expect(detectCsvSeparator('h')).toBe(',');
  });

  it('assertSheetBounds validates its limits', () => {
    expect(() =>
      assertSheetBounds({ '!ref': 'A1:B2' } as any, { maxRows: NaN }),
    ).toThrow(RangeError);
  });

  it('assertSheetBounds checks the declared range', () => {
    expect(
      errorOf(() => assertSheetBounds({ '!ref': 'A1:B200' } as any, opts)),
    ).toEqual({ reason: 'TOO_MANY_ROWS', max: MAX_ROWS });
    expect(
      errorOf(() => assertSheetBounds({ '!ref': 'A1:XFD2' } as any, opts)),
    ).toEqual({ reason: 'TOO_MANY_COLUMNS', max: MAX_CSV_COLUMNS });
    expect(
      errorOf(() => assertSheetBounds({ '!ref': 'A1:C101' } as any, opts)),
    ).toBeNull();
  });
});

describe('readBoundedCsvSheet: text decoding (B2)', () => {
  const NAME = 'Café Ñoño — O’Brien';

  it('reads UTF-8 without a BOM intact, from a Buffer and from a string', () => {
    const csv = `Name,Amount\n${NAME},1\n`;
    for (const input of [Buffer.from(csv, 'utf8'), csv]) {
      const sheet = readBoundedCsvSheet(input, opts);
      expect(sheet.rows[0].Name).toBe(NAME);
    }
  });

  it('reads UTF-8 with a BOM intact', () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`Name,Amount\n${NAME},1\n`, 'utf8'),
    ]);
    const sheet = readBoundedCsvSheet(bytes, opts);
    expect(sheet.columns).toEqual(['Name', 'Amount']);
    expect(sheet.rows[0].Name).toBe(NAME);
  });

  it('falls back to Windows-1252 for bytes that are not UTF-8, never U+FFFD', () => {
    // "Café" and "O’Brien" in Windows-1252: 0xE9 = é, 0x92 = ’.
    const bytes = Buffer.from([
      ...Buffer.from('Name,Amount\nCaf', 'latin1'),
      0xe9,
      ...Buffer.from(' O', 'latin1'),
      0x92,
      ...Buffer.from('Brien,1\n', 'latin1'),
    ]);
    const sheet = readBoundedCsvSheet(bytes, opts);
    expect(sheet.rows[0].Name).toBe('Café O’Brien');
    expect(JSON.stringify(sheet.rows)).not.toContain('\uFFFD');
  });

  it('runs the first-byte sniffs on the raw bytes before decoding', () => {
    const readSpy = jest.spyOn(XLSX, 'read');
    try {
      for (const raw of [
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x41]), // OLE
        Buffer.from('ID;PWXL;N;E\n', 'latin1'), // SYLK
        Buffer.from([0x03, 0x7e, 0x0c, 0x01, 0x41]), // DBF
      ]) {
        expect(errorOf(() => readBoundedCsvSheet(raw, opts))).toEqual({
          reason: 'FORMAT_UNKNOWN',
          max: undefined,
        });
      }
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      readSpy.mockRestore();
    }
  });
});

describe('readBoundedCsvSheet: separator below title rows (B3)', () => {
  const scan: BoundedCsvOptions = { ...opts, separatorScanLines: 20 };

  it('keeps the first-line rule by default', () => {
    const sheet = readBoundedCsvSheet(
      'Acme Ltd\nCustomer;Email\nA;a@b.c\n',
      opts,
    );
    expect(sheet.worksheet.A2.v).toBe('Customer;Email');
  });

  it('detects the separator below title rows without one', () => {
    const sheet = readBoundedCsvSheet(
      'Acme Ltd\nCustomer Contact List\n\nCustomer;Email\nA;a@b.c\n',
      scan,
    );
    expect(sheet.worksheet.A4.v).toBe('Customer');
    expect(sheet.worksheet.B4.v).toBe('Email');
    expect(sheet.worksheet.B5.v).toBe('a@b.c');
  });

  it('ignores separators inside quoted title cells', () => {
    const sheet = readBoundedCsvSheet(
      '"Acme, Ltd"\n\nCustomer;Email\nA;a@b.c\n',
      scan,
    );
    expect(sheet.worksheet.A3.v).toBe('Customer');
    expect(sheet.worksheet.B3.v).toBe('Email');
  });

  it('still lets a sep= hint win over the title-row scan', () => {
    const sheet = readBoundedCsvSheet('sep=|\nAcme\n\na|b;c\n1|2;3\n', scan);
    expect(sheet.worksheet.B3.v).toBe('b;c');
  });

  it('refuses a non-positive scan length as a programming error', () => {
    expect(() =>
      readBoundedCsvSheet('a\n', { ...opts, separatorScanLines: 0 }),
    ).toThrow(RangeError);
  });

  it('still refuses a wide line after many title rows', () => {
    const titles = Array.from({ length: 40 }, (_, i) => `Title ${i}`);
    const wide = Array.from({ length: MAX_CSV_COLUMNS + 1 }, (_, i) => `C${i}`);
    const refused = { reason: 'TOO_MANY_COLUMNS', max: MAX_CSV_COLUMNS };
    // Past the scan window: the comma default still caps the wide line.
    const past = [...titles, wide.join(','), '1'].join('\n');
    expect(errorOf(() => readBoundedCsvSheet(past, scan))).toEqual(refused);
    // A title row that picks the separator: the wide line is capped with that same separator.
    const steered = ['Acme', 'x;y', ...titles, wide.join(';'), '1'].join('\n');
    expect(errorOf(() => readBoundedCsvSheet(steered, scan))).toEqual(refused);
  });

  it('scans no further than maxHeaderBytes for the separator', () => {
    const filler = 'x'.repeat(200);
    const csv = `${filler}\n${filler}\na;b\n1;2\n`;
    const narrow = readBoundedCsvSheet(csv, { ...scan, maxHeaderBytes: 300 });
    expect(narrow.worksheet.A3.v).toBe('a;b'); // past the window: comma default
    const wide = readBoundedCsvSheet(csv, scan);
    expect(wide.worksheet.A3.v).toBe('a');
  });
});
