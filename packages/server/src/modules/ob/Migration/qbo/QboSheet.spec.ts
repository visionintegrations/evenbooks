import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as XLSX from 'xlsx';
import {
  MAX_FILE_BYTES,
  MAX_SHEET_COLUMNS,
  MAX_SHEET_ROWS,
  readQboSheet,
  readSheetMatrix,
} from './QboSheet';
import { QboResource } from './QboColumns';

const text = (lines: string[]) => Buffer.from(lines.join('\n'), 'utf8');

const failure = (fn: () => unknown): any => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('expected the read to fail');
};

const FIXTURES = resolve(
  __dirname,
  '../../../../../../../scripts/evenbooks/fixtures/qbo',
);
const FIXTURE_FILES: Array<[string, QboResource]> = [
  ['accounts.csv', 'accounts'],
  ['customers.csv', 'customers'],
  ['vendors.csv', 'vendors'],
  ['items.csv', 'items'],
  ['open_invoices.csv', 'invoices'],
  ['unpaid_bills.csv', 'bills'],
  ['customers_utf8.csv', 'customers'],
];

describe('readSheetMatrix: bounded CSV reading', () => {
  it.each([
    ['SYLK', 'ID;PWXL;N;E\nC;Y1;X1;K"Account"'],
    ['HTML', '<table><tr><td>Account</td></tr></table>'],
    ['RTF', '{\\rtf1\\ansi Account,Type}'],
    ['DIF', 'TABLE\n0,1\n"EXCEL"\nVECTORS\n0,1\n""'],
  ])('refuses a %s file named .csv as IMPORT_FILE_INVALID', (_name, body) => {
    const err = failure(() => readSheetMatrix(Buffer.from(body, 'utf8')));
    expect(err).toMatchObject({
      errorType: 'IMPORT_FILE_INVALID',
      message: 'The file could not be read as CSV or Excel.',
    });
  });

  it('refuses more than the row cap with limit "rows"', () => {
    const lines = ['Account,Type'];
    for (let i = 0; i < MAX_SHEET_ROWS + 31; i++) lines.push(`Acct ${i},Bank`);
    const err = failure(() => readSheetMatrix(text(lines)));
    expect(err.errorType).toBe('IMPORT_FILE_TOO_LARGE');
    expect(err.payload).toMatchObject({
      limit: 'rows',
      maxRows: MAX_SHEET_ROWS,
    });
    expect(err.message).toContain(`more than ${MAX_SHEET_ROWS} rows`);
  });

  it('refuses more than the column cap with limit "columns"', () => {
    const header = Array.from(
      { length: MAX_SHEET_COLUMNS + 1 },
      (_, i) => `C${i}`,
    ).join(',');
    const err = failure(() => readSheetMatrix(text([header, 'a,b'])));
    expect(err.errorType).toBe('IMPORT_FILE_TOO_LARGE');
    expect(err.payload).toMatchObject({
      limit: 'columns',
      maxColumns: MAX_SHEET_COLUMNS,
    });
  });

  it('reports limit "bytes" for an oversized upload', () => {
    const err = failure(() =>
      readSheetMatrix(Buffer.alloc(MAX_FILE_BYTES + 1, 0x61)),
    );
    expect(err).toMatchObject({
      errorType: 'IMPORT_FILE_TOO_LARGE',
      payload: expect.objectContaining({ limit: 'bytes' }),
    });
  });

  it('reads a sep=; hinted semicolon file like the comma file', () => {
    const comma = readSheetMatrix(text(['Account,Type', 'Checking,Bank']));
    const semi = readSheetMatrix(
      text(['sep=;', 'Account;Type', 'Checking;Bank']),
    );
    const bare = readSheetMatrix(text(['Account;Type', 'Checking;Bank']));
    expect(semi).toEqual(comma);
    expect(bare).toEqual(comma);
  });

  it('keeps file row numbers with a BOM, title rows, blank lines and totals', () => {
    const out = readQboSheet(
      'bills',
      text([
        '﻿Northwind Sample Co',
        'Unpaid Bills',
        '',
        'Date,Transaction type,Num,Due date,Amount,Open balance',
        'Hilltop Paper',
        '',
        '12/01/2025,Bill,B-1,12/31/2025,100.00,100.00',
        'Total for Hilltop Paper,,,,100.00,100.00',
        'TOTAL,,,,100.00,100.00',
      ]),
    );
    expect(out.headerRow).toBe(4);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].row).toBe(7);
  });

  it('never silently truncates when blank lines are interleaved near the cap', () => {
    const lines = ['Account,Type'];
    for (let i = 0; i < MAX_SHEET_ROWS; i++) lines.push(`Acct ${i},Bank`, '');
    let rows: number | null = null;
    let err: any = null;
    try {
      rows = readQboSheet('accounts', text(lines)).rows.length;
    } catch (e) {
      err = e;
    }
    if (err) {
      expect(err.errorType).toBe('IMPORT_FILE_TOO_LARGE');
      expect(err.payload.limit).toBe('rows');
    } else {
      expect(rows).toBe(MAX_SHEET_ROWS);
    }
  });

  it.each(FIXTURE_FILES)(
    'parses fixture %s exactly as before',
    (file, resource) => {
      const out = readQboSheet(resource, readFileSync(resolve(FIXTURES, file)));
      expect(out).toMatchSnapshot();
    },
  );
});

describe('readSheetMatrix: OLE signature and text encoding', () => {
  it('refuses D0 CF without the full OLE signature, without the unbounded reader (B1)', () => {
    const readSpy = jest.spyOn(XLSX, 'read');
    try {
      const body = Buffer.concat([
        Buffer.from([0xd0, 0xcf]),
        Buffer.from('Account,Type\nChecking,Bank\n', 'utf8'),
      ]);
      expect(failure(() => readSheetMatrix(body))).toMatchObject({
        errorType: 'IMPORT_FILE_INVALID',
      });
      expect(
        readSpy.mock.calls.filter(([, o]) => (o as any)?.type === 'buffer'),
      ).toEqual([]);
    } finally {
      readSpy.mockRestore();
    }
  });

  it('keeps UTF-8 names without a BOM intact (B2)', () => {
    const name = 'Café Ñoño — O’Brien';
    const out = readQboSheet(
      'customers',
      text([
        'Acme Ltd',
        'Customer Contact List',
        '',
        'Customer,Email',
        `${name},a@b.example`,
      ]),
    );
    expect(out.rows[0].cells.name).toBe(name);
  });

  it.each([
    ['a company name', 'Acme, Inc.'],
    ['a date line', 'Stand 31. Dezember, 2025'],
  ])(
    'reads a semicolon file whose title row holds a comma (%s)',
    (_n, title) => {
      const matrix = readSheetMatrix(
        text([title, 'Customer Contact List', '', 'Customer;Email', 'A;a@b.c']),
      );
      expect(matrix[3]).toEqual(['Customer', 'Email']);
      expect(matrix[4]).toEqual(['A', 'a@b.c']);
    },
  );

  it('reads a comma file whose title row holds a semicolon', () => {
    const matrix = readSheetMatrix(
      text([
        'Acme; Ltd',
        'Customer Contact List',
        '',
        'Customer,Email',
        'A,a@b.c',
      ]),
    );
    expect(matrix[3]).toEqual(['Customer', 'Email']);
  });

  it('finds a semicolon header below the QuickBooks title rows (B3)', () => {
    const matrix = readSheetMatrix(
      text([
        'Acme Ltd',
        'Customer Contact List',
        '',
        'Customer;Email',
        'A;a@b.c',
      ]),
    );
    expect(matrix[3]).toEqual(['Customer', 'Email']);
  });
});
