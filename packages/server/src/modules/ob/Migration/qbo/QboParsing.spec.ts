import {
  parseMoneyToCents,
  parseQboDate,
  parseConversionDate,
  splitFullName,
  parseTermsName,
  normaliseHeader,
} from './QboValues';
import { readQboSheet } from './QboSheet';
import { mapQboAccountType } from './QboAccountTypes';
import { parseQboRow } from './QboRows';

const sheet = (lines: string[]) => Buffer.from(lines.join('\n'), 'utf8');

describe('QboValues', () => {
  it('parses money in QuickBooks export formats to cents', () => {
    expect(parseMoneyToCents('$1,234.56')).toBe(123456);
    expect(parseMoneyToCents('-12.00')).toBe(-1200);
    expect(parseMoneyToCents('(12.50)')).toBe(-1250);
    expect(parseMoneyToCents(99.999)).toBe(10000);
    expect(parseMoneyToCents('')).toBeNull();
    expect(parseMoneyToCents(undefined)).toBeNull();
    expect(parseMoneyToCents('abc')).toBeNaN();
  });

  it('parses US, ISO and Excel serial dates', () => {
    expect(parseQboDate('01/05/2026')).toBe('2026-01-05');
    expect(parseQboDate('1/5/26')).toBe('2026-01-05');
    expect(parseQboDate('2025-12-31')).toBe('2025-12-31');
    expect(parseQboDate(46027)).toBe('2026-01-05');
    expect(parseQboDate('13/40/2026')).toBeNull();
    expect(parseQboDate('')).toBeNull();
  });

  it('parses a typed conversion date strictly (no serials, years 1900-2100)', () => {
    expect(parseConversionDate('2025-12-31')).toBe('2025-12-31');
    expect(parseConversionDate('12/31/2025')).toBe('2025-12-31');
    expect(parseConversionDate('20251231')).toBeNull();
    expect(parseConversionDate('46022')).toBeNull();
    expect(parseConversionDate(46022)).toBeNull();
    expect(parseConversionDate('1899-12-31')).toBeNull();
    expect(parseConversionDate('2101-01-01')).toBeNull();
    expect(parseConversionDate('not-a-date')).toBeNull();
    // Real spreadsheet cells keep accepting serials.
    expect(parseQboDate(46027)).toBe('2026-01-05');
  });

  it('splits Parent:Child full names', () => {
    expect(splitFullName('Acme Events:Spring Gala')).toEqual([
      'Acme Events',
      'Spring Gala',
    ]);
    expect(splitFullName(' Solo ')).toEqual(['Solo']);
    expect(splitFullName('A::B')).toEqual(['A', 'B']);
  });

  it('parses Net N and Due on receipt terms', () => {
    expect(parseTermsName('Net 30')).toEqual({ dueDays: 30 });
    expect(parseTermsName('net15')).toEqual({ dueDays: 15 });
    expect(parseTermsName('Due on receipt')).toEqual({ dueDays: 0 });
    expect(parseTermsName('2% 10 Net 30')).toBeNull();
  });

  it('normalises headers', () => {
    expect(normaliseHeader('Product/Service Name')).toBe('productservicename');
    expect(normaliseHeader(' Account # ')).toBe('account');
  });
});

describe('readQboSheet', () => {
  it('skips report title rows and finds the header', () => {
    const out = readQboSheet(
      'accounts',
      sheet([
        'Sample Company',
        'Account List',
        '',
        'Account,Type,Detail type,Description,Balance',
        'Checking,Bank,Checking,Main account,"1,000.00"',
        'Vehicles:Truck,Fixed Assets,Vehicles,,',
        '',
        '"Monday, January 05, 2026 10:00 AM GMT-05:00"',
      ]),
    );
    expect(out.missing).toEqual([]);
    expect(out.rows.map((r) => r.cells.name)).toEqual([
      'Checking',
      'Vehicles:Truck',
    ]);
    expect(out.rows[0].cells.type).toBe('Bank');
    expect(out.rows[0].row).toBe(5);
  });

  it('understands grouped open-invoice reports', () => {
    const out = readQboSheet(
      'invoices',
      sheet([
        'Sample Company',
        'Open Invoices',
        'As of December 31, 2025',
        ',Date,Transaction type,Num,Due date,Amount,Open balance',
        'Acme Events,,,,,,',
        ',12/01/2025,Invoice,1001,12/31/2025,"1,200.00","1,200.00"',
        'Total for Acme Events,,,,,"$1,200.00","$1,200.00"',
        'TOTAL,,,,,"$1,200.00","$1,200.00"',
      ]),
    );
    expect(out.missing).toEqual([]);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].cells).toMatchObject({
      customer: 'Acme Events',
      num: '1001',
      openBalance: '1,200.00',
    });
  });

  it('reports missing required columns', () => {
    const out = readQboSheet('items', sheet(['Foo,Bar', '1,2']));
    expect(out.missing).toContain('name');
  });
});

describe('mapQboAccountType', () => {
  it('maps QuickBooks types and detail types onto engine types and A3 detail types', () => {
    expect(mapQboAccountType('Bank', 'Checking')).toMatchObject({
      accountType: 'bank',
      detailType: 'checking',
    });
    expect(mapQboAccountType('Bank', 'Cash on hand')).toMatchObject({
      accountType: 'cash',
      detailType: 'cash_on_hand',
    });
    expect(
      mapQboAccountType(
        'Accounts receivable (A/R)',
        'Accounts Receivable (A/R)',
      ),
    ).toMatchObject({ accountType: 'accounts-receivable' });
    expect(
      mapQboAccountType('Other Current Assets', 'Inventory'),
    ).toMatchObject({ accountType: 'inventory', detailType: 'inventory' });
    expect(mapQboAccountType('Long Term Liabilities', '')).toMatchObject({
      accountType: 'long-term-liability',
      detailType: null,
    });
    expect(
      mapQboAccountType('Expenses', 'Rent or Lease of Buildings'),
    ).toMatchObject({
      accountType: 'expense',
      detailType: 'rent_or_lease_of_buildings',
    });
  });

  it('warns on an unknown detail type and errors on an unknown type', () => {
    const odd = mapQboAccountType('Expenses', 'Space travel');
    expect(odd.accountType).toBe('expense');
    expect(odd.detailType).toBeNull();
    expect(odd.warning).toMatch(/Space travel/);
    expect(mapQboAccountType('Nonsense', '').accountType).toBeNull();
  });
});

describe('parseQboRow', () => {
  it('validates an account row', () => {
    const ok = parseQboRow('accounts', {
      name: 'Vehicles:Truck',
      type: 'Fixed Assets',
      detailType: 'Vehicles',
      code: '1510',
    });
    expect(ok.errors).toEqual([]);
    expect(ok.key).toBe('Vehicles:Truck');
    expect(ok.data).toMatchObject({
      name: 'Truck',
      parentPath: ['Vehicles'],
      accountType: 'fixed-asset',
      code: '1510',
    });
    const bad = parseQboRow('accounts', {
      name: 'AB',
      type: 'Bank',
      code: '1',
    });
    expect(bad.errors.map((e) => e.code)).toEqual([
      'ACCOUNT_NAME_INVALID',
      'ACCOUNT_CODE_INVALID',
    ]);
  });

  it('validates a customer row with sub-customer and terms', () => {
    const r = parseQboRow('customers', {
      name: 'Acme Events:Spring Gala',
      email: 'events@example.com',
      terms: 'Net 30',
      openingBalance: '250.00',
    });
    expect(r.errors).toEqual([]);
    expect(r.data).toMatchObject({
      displayName: 'Spring Gala',
      parentPath: ['Acme Events'],
      terms: 'Net 30',
    });
    expect(r.warnings[0]).toMatch(/opening balance/i);
    const deep = parseQboRow('customers', { name: 'A:B:C:D:E:F' });
    expect(deep.errors[0].code).toBe('SUB_CUSTOMER_DEPTH_EXCEEDED');
  });

  it('validates an item row', () => {
    const r = parseQboRow('items', {
      name: 'Consulting',
      type: 'Service',
      price: '$150.00',
      incomeAccount: 'Services',
      cost: '',
    });
    expect(r.errors).toEqual([]);
    expect(r.data).toMatchObject({
      type: 'service',
      sellPrice: 150,
      sellable: true,
      purchasable: false,
      incomeAccount: 'Services',
    });
    expect(
      parseQboRow('items', { name: 'X1', type: 'Bundle' }).errors[0].code,
    ).toBe('ITEM_TYPE_UNSUPPORTED');
    expect(
      parseQboRow('items', { name: 'X2', type: 'Service', price: '5' })
        .errors[0].code,
    ).toBe('INCOME_ACCOUNT_REQUIRED');
  });

  it('validates an open invoice row against the conversion date', () => {
    const base = {
      num: '1001',
      customer: 'Acme Events',
      date: '12/01/2025',
      dueDate: '12/31/2025',
      amount: '1,500.00',
      openBalance: '1,200.00',
      txnType: 'Invoice',
    };
    const ok = parseQboRow('invoices', base, { conversionDate: '2025-12-31' });
    expect(ok.errors).toEqual([]);
    expect(ok.key).toBe('1001');
    expect(ok.data).toMatchObject({
      contactName: 'Acme Events',
      date: '2025-12-01',
      dueDate: '2025-12-31',
      openCents: 120000,
      amountCents: 150000,
    });
    const codes = (over: object) =>
      parseQboRow(
        'invoices',
        { ...base, ...over },
        { conversionDate: '2025-12-31' },
      ).errors.map((e) => e.code);
    expect(codes({ date: '01/02/2026' })).toEqual(['DATE_AFTER_CONVERSION']);
    expect(codes({ openBalance: '2,000.00' })).toEqual([
      'OPEN_BALANCE_EXCEEDS_AMOUNT',
    ]);
    expect(codes({ openBalance: '0.00' })).toEqual(['OPEN_BALANCE_INVALID']);
    expect(codes({ txnType: 'Credit Memo' })).toEqual([
      'UNSUPPORTED_TRANSACTION_TYPE',
    ]);
    expect(codes({ num: '' })).toEqual(['NUMBER_REQUIRED']);
  });

  it('keys bills by vendor, number and date', () => {
    const r = parseQboRow('bills', {
      num: 'V-77',
      vendor: 'Paper Supply',
      date: '2025-12-10',
      openBalance: '450.00',
    });
    expect(r.errors).toEqual([]);
    expect(r.key).toBe('Paper Supply|V-77|2025-12-10');
    expect(r.data).toMatchObject({ number: 'V-77', openCents: 45000 });
  });
});

describe('readQboSheet (xlsx)', () => {
  it('reads Excel exports with numeric amounts and serial dates', () => {
    const XLSX = require('xlsx');
    const ws = XLSX.utils.aoa_to_sheet([
      ['Sample Company'],
      ['Unpaid Bills'],
      [],
      ['', 'Date', 'Transaction type', 'Num', 'Vendor', 'Open balance'],
      ['', 46000, 'Bill', 'B-1', 'Paper Supply', 450.5],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const out = readQboSheet('bills', buffer);
    expect(out.rows).toHaveLength(1);
    const parsed = parseQboRow('bills', out.rows[0].cells);
    expect(parsed.errors).toEqual([]);
    expect(parsed.data).toMatchObject({ date: '2025-12-09', openCents: 45050 });
  });
});

describe('readQboSheet limits', () => {
  it('rejects too many rows and oversized zips with a clear error', () => {
    const { MAX_SHEET_ROWS, zipInflatedSize } = require('./QboSheet');
    const big = ['Account,Type'];
    for (let i = 0; i < MAX_SHEET_ROWS + 40; i++) big.push(`Acct ${i},Bank`);
    expect(() => readQboSheet('accounts', sheet(big))).toThrow(
      expect.objectContaining({ errorType: 'IMPORT_FILE_TOO_LARGE' }),
    );

    const XLSX = require('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a']]), 'S');
    const xlsx = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    expect(zipInflatedSize(xlsx)).toBeGreaterThan(0);
    // The cap is enforced on the inflated bytes, whatever sizes the headers declare.
    expect(zipInflatedSize(xlsx, 10)).toBe('too-large');
    expect(() =>
      readQboSheet('accounts', Buffer.from('PK\u0003\u0004not a zip')),
    ).toThrow(expect.objectContaining({ errorType: 'IMPORT_FILE_INVALID' }));
  });
});
