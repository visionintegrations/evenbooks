import * as XLSX from 'xlsx';
import { parseAmountToMilli, fromMilli } from '../money';
import { detectFormat, parseOfx, MAX_STATEMENT_ROWS } from './ofx';
import {
  parseCsvStatement,
  readCsvColumns,
  parseStatementDate,
  assertSheetBounds,
  MAX_CSV_COLUMNS,
} from './csv';
import { assignDedupeKeys } from './dedupe';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('C1 parseAmountToMilli', () => {
  it.each([
    ['12.5', 12500],
    ['-12.50', -12500],
    ['1,234.56', 1234560],
    ['$1,234.56', 1234560],
    ['(12.50)', -12500],
    ['12.50-', -12500],
    ['+7', 7000],
    [' 0.001 ', 1],
    ['-0.0005', -1],
    ['100.0049', 100005],
  ])('%s -> %d', (input, milli) => {
    expect(parseAmountToMilli(input)).toBe(milli);
  });

  it.each(['', 'abc', '1.2.3', '--5', null, undefined])(
    'rejects %p',
    (input) => {
      expect(parseAmountToMilli(input as any)).toBeNull();
    },
  );

  it('never goes through float multiplication (0.29 stays 290)', () => {
    expect(parseAmountToMilli('0.29')).toBe(290);
    expect(parseAmountToMilli('1.005')).toBe(1005);
    expect(fromMilli(290)).toBe(0.29);
  });
});

const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:USASCII

<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20261201120000<LANGUAGE>ENG</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1>
<STMTTRNRS>
<TRNUID>1
<STMTRS>
<CURDEF>USD
<BANKACCTFROM><BANKID>000000000<ACCTID>0000<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>20261101
<DTEND>20261130
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261103120000.000[-5:EST]
<TRNAMT>-120.00
<FITID>A-1001
<CHECKNUM>1043
<NAME>OFFICE SUPPLY &amp; CO
<MEMO>POS PURCHASE
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261105
<TRNAMT>500.00
<FITID>A-1002
<NAME>CLIENT DEPOSIT
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>1380.00<DTASOF>20261130</LEDGERBAL>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

const OFX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="220" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>
<OFX>
  <CREDITCARDMSGSRSV1>
    <CCSTMTTRNRS>
      <CCSTMTRS>
        <CURDEF>USD</CURDEF>
        <BANKTRANLIST>
          <STMTTRN>
            <TRNTYPE>DEBIT</TRNTYPE>
            <DTPOSTED>20261110</DTPOSTED>
            <TRNAMT>-45.10</TRNAMT>
            <FITID>CC-9</FITID>
            <NAME>FUEL STOP</NAME>
          </STMTTRN>
        </BANKTRANLIST>
        <LEDGERBAL><BALAMT>-45.10</BALAMT><DTASOF>20261130120000</DTASOF></LEDGERBAL>
      </CCSTMTRS>
    </CCSTMTTRNRS>
  </CREDITCARDMSGSRSV1>
</OFX>`;

describe('C1 OFX parser', () => {
  it('detects formats', () => {
    expect(detectFormat(OFX_SGML)).toBe('ofx');
    expect(detectFormat(OFX_XML)).toBe('ofx');
    expect(detectFormat('Date,Description,Amount\n')).toBe('csv');
    expect(detectFormat('  ')).toBeNull();
  });

  it('parses OFX 1.x SGML (unclosed tags, entities, timezone dates)', () => {
    const st = parseOfx(OFX_SGML);
    expect(st.currency).toBe('USD');
    expect(st.accountType).toBe('bank');
    expect(st.transactions).toEqual([
      {
        date: '2026-11-03',
        amountMilli: -120000,
        description: 'OFFICE SUPPLY & CO',
        payee: 'OFFICE SUPPLY & CO',
        memo: 'POS PURCHASE',
        fitid: 'A-1001',
        checkNumber: '1043',
        referenceNo: '1043',
      },
      {
        date: '2026-11-05',
        amountMilli: 500000,
        description: 'CLIENT DEPOSIT',
        payee: 'CLIENT DEPOSIT',
        memo: null,
        fitid: 'A-1002',
        checkNumber: null,
        referenceNo: null,
      },
    ]);
    expect(st.ledgerBalanceMilli).toBe(1380000);
    expect(st.ledgerBalanceDate).toBe('2026-11-30');
  });

  it('parses OFX 2.x XML credit card statements (QFX/QBO are the same shape)', () => {
    const st = parseOfx(OFX_XML);
    expect(st.accountType).toBe('credit_card');
    expect(st.transactions).toHaveLength(1);
    expect(st.transactions[0]).toMatchObject({
      date: '2026-11-10',
      amountMilli: -45100,
      fitid: 'CC-9',
      description: 'FUEL STOP',
    });
    expect(st.ledgerBalanceDate).toBe('2026-11-30');
  });

  it('uses MEMO as the description when NAME is missing', () => {
    const st = parseOfx(
      '<OFX><BANKTRANLIST><STMTTRN><DTPOSTED>20260102<TRNAMT>1.00<FITID>X<MEMO>ONLY MEMO</STMTTRN></BANKTRANLIST></OFX>',
    );
    expect(st.transactions[0].description).toBe('ONLY MEMO');
  });

  it('rejects files without transactions or with bad amounts', () => {
    expect(codeOf(() => parseOfx('<OFX></OFX>'))).toBe('BANK_FEED_FILE_EMPTY');
    expect(
      codeOf(() =>
        parseOfx(
          '<OFX><STMTTRN><DTPOSTED>20260102<TRNAMT>abc<FITID>X</STMTTRN></OFX>',
        ),
      ),
    ).toBe('BANK_FEED_OFX_INVALID');
    expect(
      codeOf(() =>
        parseOfx(
          '<OFX><STMTTRN><DTPOSTED>2026<TRNAMT>1<FITID>X</STMTTRN></OFX>',
        ),
      ),
    ).toBe('BANK_FEED_OFX_INVALID');
  });
});

const CSV_SINGLE = `Date,Description,Amount,Ref
11/03/2026,COFFEE HOUSE,-4.50,
11/03/2026,COFFEE HOUSE,-4.50,
11/05/2026,"CLIENT, DEPOSIT","1,500.00",D-1
`;

const CSV_DEBIT_CREDIT = `Posted,Details,Debit,Credit
03/11/2026,RENT,1200.00,
05/11/2026,REFUND,,(15.25)
06/11/2026,INTEREST,,0.42
`;

describe('C1 OFX parser: hostile input', () => {
  const head = 'OFXHEADER:100\nDATA:OFXSGML\n\n<OFX><STMTRS><BANKTRANLIST>\n';

  it('scans 1 MB of unclosed <STMTTRN> tags in linear time', () => {
    const content = head + '<STMTTRN><TRNAMT>1.00'.repeat(50_000);
    expect(content.length).toBeGreaterThan(1_000_000);
    const started = Date.now();
    expect(codeOf(() => parseOfx(content))).toBe('BANK_FEED_FILE_EMPTY');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('scans unclosed aggregates (no </STMTRS>, no </STMTTRN>) quickly', () => {
    const content = '<OFX>' + '<STMTRS><STMTTRN><CCSTMTRS>'.repeat(40_000);
    const started = Date.now();
    expect(codeOf(() => parseOfx(content))).toBe('BANK_FEED_FILE_EMPTY');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it(`refuses more than ${MAX_STATEMENT_ROWS} transactions`, () => {
    const trn =
      '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261201<TRNAMT>-1.00<FITID>X</STMTTRN>';
    const content =
      head +
      trn.repeat(MAX_STATEMENT_ROWS + 1) +
      '</BANKTRANLIST></STMTRS></OFX>';
    expect(codeOf(() => parseOfx(content))).toBe('BANK_FEED_TOO_MANY_ROWS');
    const ok =
      head + trn.repeat(MAX_STATEMENT_ROWS) + '</BANKTRANLIST></STMTRS></OFX>';
    expect(parseOfx(ok).transactions).toHaveLength(MAX_STATEMENT_ROWS);
  });
});

describe('C1 CSV statement mapping (reuses the Import sheet reader)', () => {
  it('lists the header columns', () => {
    expect(readCsvColumns(CSV_SINGLE)).toEqual([
      'Date',
      'Description',
      'Amount',
      'Ref',
    ]);
  });

  it('maps a single signed amount column', () => {
    const rows = parseCsvStatement(CSV_SINGLE, {
      dateColumn: 'Date',
      descriptionColumn: 'Description',
      amountMode: 'single',
      amountColumn: 'Amount',
      referenceColumn: 'Ref',
      dateFormat: 'MM/DD/YYYY',
    });
    expect(rows.map((r) => [r.date, r.amountMilli, r.description])).toEqual([
      ['2026-11-03', -4500, 'COFFEE HOUSE'],
      ['2026-11-03', -4500, 'COFFEE HOUSE'],
      ['2026-11-05', 1500000, 'CLIENT, DEPOSIT'],
    ]);
    expect(rows[2].referenceNo).toBe('D-1');
    expect(rows[0].referenceNo).toBeNull();
  });

  it('negates a single column when the bank shows money out as positive', () => {
    const rows = parseCsvStatement(CSV_SINGLE, {
      dateColumn: 'Date',
      descriptionColumn: 'Description',
      amountMode: 'single',
      amountColumn: 'Amount',
      negate: true,
      dateFormat: 'MM/DD/YYYY',
    });
    expect(rows[0].amountMilli).toBe(4500);
  });

  it('maps debit/credit columns: debit = money out, credit = money in', () => {
    const rows = parseCsvStatement(CSV_DEBIT_CREDIT, {
      dateColumn: 'Posted',
      descriptionColumn: 'Details',
      amountMode: 'debit_credit',
      debitColumn: 'Debit',
      creditColumn: 'Credit',
      dateFormat: 'DD/MM/YYYY',
    });
    expect(rows.map((r) => [r.date, r.amountMilli])).toEqual([
      ['2026-11-03', -1200000],
      // A credit shown in brackets is still money in (sign of the column wins).
      ['2026-11-05', 15250],
      ['2026-11-06', 420],
    ]);
  });

  it('rejects an unmapped column and reports the bad row number', () => {
    expect(
      codeOf(() =>
        parseCsvStatement(CSV_SINGLE, {
          dateColumn: 'Nope',
          descriptionColumn: 'Description',
          amountMode: 'single',
          amountColumn: 'Amount',
          dateFormat: 'MM/DD/YYYY',
        }),
      ),
    ).toBe('BANK_FEED_CSV_MAPPING_INVALID');

    let payload: any;
    try {
      parseCsvStatement('Date,Description,Amount\n13/45/2026,X,1\n', {
        dateColumn: 'Date',
        descriptionColumn: 'Description',
        amountMode: 'single',
        amountColumn: 'Amount',
        dateFormat: 'MM/DD/YYYY',
      });
    } catch (e: any) {
      payload = e;
    }
    expect(payload.errorType).toBe('BANK_FEED_CSV_ROW_INVALID');
    expect(payload.payload).toMatchObject({ row: 2, field: 'date' });
  });

  it('skips blank rows and rows with zero amount in both columns', () => {
    const rows = parseCsvStatement(
      'Date,Description,Debit,Credit\n01/02/2026,X,,\n\n01/03/2026,Y,1.00,\n',
      {
        dateColumn: 'Date',
        descriptionColumn: 'Description',
        amountMode: 'debit_credit',
        debitColumn: 'Debit',
        creditColumn: 'Credit',
        dateFormat: 'MM/DD/YYYY',
      },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toBe('Y');
  });

  it.each([
    ['2026-11-03', 'YYYY-MM-DD', '2026-11-03'],
    ['3/11/26', 'DD/MM/YY', '2026-11-03'],
    ['11/3/26', 'MM/DD/YY', '2026-11-03'],
    ['02/30/2026', 'MM/DD/YYYY', null],
  ])('parses date %s as %s', (value, fmt, expected) => {
    expect(parseStatementDate(value, fmt as any)).toBe(expected);
  });
});

describe('C1 CSV caps', () => {
  const mapping = {
    dateColumn: 'Date',
    descriptionColumn: 'Description',
    amountMode: 'single' as const,
    amountColumn: 'Amount',
    dateFormat: 'YYYY-MM-DD' as const,
  };

  it(`refuses more than ${MAX_STATEMENT_ROWS} rows before parsing`, () => {
    const csv =
      'Date,Description,Amount\n' +
      '2026-12-01,X,-1.00\n'.repeat(MAX_STATEMENT_ROWS + 1);
    expect(codeOf(() => parseCsvStatement(csv, mapping))).toBe(
      'BANK_FEED_TOO_MANY_ROWS',
    );
  });

  it(`refuses more than ${MAX_CSV_COLUMNS} columns`, () => {
    const header = Array.from({ length: MAX_CSV_COLUMNS + 1 }, (_, i) =>
      i === 0 ? 'Date' : i === 1 ? 'Description' : i === 2 ? 'Amount' : `C${i}`,
    ).join(',');
    expect(codeOf(() => readCsvColumns(header + '\n2026-12-01,X,1\n'))).toBe(
      'BANK_FEED_TOO_MANY_COLUMNS',
    );
  });
});

describe('C1 CSV caps are checked before the sheet is built', () => {
  const mapping = {
    dateColumn: 'Date',
    descriptionColumn: 'Description',
    amountMode: 'single' as const,
    amountColumn: 'Amount',
    dateFormat: 'YYYY-MM-DD' as const,
  };
  let readSpy: jest.SpyInstance;
  beforeEach(() => {
    readSpy = jest.spyOn(XLSX, 'read');
  });
  afterEach(() => readSpy.mockRestore());

  const refusedEarly = (content: string) => {
    const code = codeOf(() => readCsvColumns(content));
    expect(readSpy).not.toHaveBeenCalled();
    return code;
  };
  const fields = (n: number, sep = ',') =>
    Array.from({ length: n }, (_, i) => `C${i}`).join(sep);

  it('caps columns at 50', () => {
    expect(MAX_CSV_COLUMNS).toBe(50);
  });

  it('counts a lone CR as a row break (xlsx does)', () => {
    expect(refusedEarly('a\r'.repeat(MAX_STATEMENT_ROWS + 5))).toBe(
      'BANK_FEED_TOO_MANY_ROWS',
    );
  });

  it(`refuses a ${MAX_CSV_COLUMNS + 1}-column file before parsing`, () => {
    expect(refusedEarly(fields(MAX_CSV_COLUMNS + 1) + '\n1,2,3\n')).toBe(
      'BANK_FEED_TOO_MANY_COLUMNS',
    );
  });

  it('refuses wide tab, semicolon and pipe headers before parsing', () => {
    for (const sep of ['\t', ';', '|']) {
      expect(refusedEarly(fields(MAX_CSV_COLUMNS + 1, sep) + '\n1\n')).toBe(
        'BANK_FEED_TOO_MANY_COLUMNS',
      );
    }
  });

  it('caps cells on every record, not only the header', () => {
    for (const sep of [',', ';', '\t', '|']) {
      const csv = `h1${sep}h2\n` + `a${sep}`.repeat(MAX_CSV_COLUMNS + 1);
      expect(refusedEarly(csv)).toBe('BANK_FEED_TOO_MANY_COLUMNS');
    }
    // The reviewer's payload: `h` then a huge comma line.
    expect(refusedEarly('h\n' + 'a,'.repeat(50_000))).toBe(
      'BANK_FEED_TOO_MANY_COLUMNS',
    );
  });

  it('refuses a quoted field that joins physical lines into one huge record', () => {
    // xlsx toggles quote mode only when a field starts with a quote, so each `",` re-opens a quoted field
    // and the newlines inside never end the record.
    const csv = 'h\n"' + ('\n",' + ','.repeat(398) + ',"').repeat(200);
    expect(refusedEarly(csv)).toBe('BANK_FEED_TOO_MANY_COLUMNS');
  });

  it('refuses stacked or malformed sep= hint lines (xlsx would honour them over FS)', () => {
    expect(refusedEarly('sep=,\nsep=;\nh\n' + 'a;'.repeat(1000))).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    expect(refusedEarly('sep=ab\nh\n' + 'a;'.repeat(1000))).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    expect(refusedEarly('\uFEFFsep=;\n\uFEFFsep=|\nh\n')).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
  });

  it('refuses text xlsx would route to another reader despite FS (DBF, SocialCalc, SYLK, XML)', () => {
    // DBF: first byte 0x30/0x31 with bytes 2 and 3 <= 0x0C / 0x1F.
    expect(refusedEarly('1,\n\n2026-12-01,X,1\n')).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    expect(refusedEarly('0;\n\n2026-12-01;X;1\n')).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    // SocialCalc ignores FS.
    expect(refusedEarly('socialcalc:version:1.5\ncell:A1:t:x\n')).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    // A bare `ID` first record is SYLK.
    expect(refusedEarly('ID\nC;Y1;X1;K"Date"\nE\n')).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    // Tab + control byte (BIFF) and a 3-byte character followed by `<` (XML).
    expect(refusedEarly('\t\u0001Date\n')).toBe('BANK_FEED_FORMAT_UNKNOWN');
    expect(refusedEarly('\uFF0C<x/>\n')).toBe('BANK_FEED_FORMAT_UNKNOWN');
  });

  it('still reads CSVs whose header starts with ID or a digit', () => {
    expect(readCsvColumns('ID,Date,Amount\n7,2026-12-01,1\n')).toEqual([
      'ID',
      'Date',
      'Amount',
    ]);
    expect(readCsvColumns('1099 Box,Date,Amount\n7,2026-12-01,1\n')).toEqual([
      '1099 Box',
      'Date',
      'Amount',
    ]);
  });

  it('maps any error thrown by xlsx to the format error', () => {
    readSpy.mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'l')");
    });
    expect(codeOf(() => readCsvColumns('Date,Amount\n2026-12-01,1\n'))).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
  });

  it('refuses a header line over 8 KB before parsing', () => {
    expect(
      refusedEarly('Date,Description,' + 'x'.repeat(9 * 1024) + '\n1,2,3\n'),
    ).toBe('BANK_FEED_FORMAT_UNKNOWN');
  });

  it('accepts a quoted description with many commas (one cell)', () => {
    const desc = '"' + 'pay, '.repeat(450) + '"';
    const rows = parseCsvStatement(
      `Date,Description,Amount\n2026-12-01,${desc},-1.00\n`,
      mapping,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].amountMilli).toBe(-1000);
  });

  it('does not count newlines inside quoted values as rows', () => {
    const csv =
      'Date,Description,Amount\n' +
      '2026-12-01,"LINE ONE\nLINE TWO\r\nLINE THREE",-1.00\n'.repeat(
        MAX_STATEMENT_ROWS,
      );
    expect(parseCsvStatement(csv, mapping)).toHaveLength(MAX_STATEMENT_ROWS);
  });

  it('caps cells by the chosen separator, so other characters in values are fine', () => {
    const csv =
      'Date,Description,Amount\n2026-12-01,' +
      'a;b|'.repeat(MAX_CSV_COLUMNS * 4) +
      ',-1.00\n';
    expect(parseCsvStatement(csv, mapping)).toHaveLength(1);
  });

  it('ignores separators inside quoted header fields when detecting', () => {
    readCsvColumns('"Date; posted";"Note, memo|x";Amount\n1;2;3\n');
    expect(readSpy.mock.calls[0][1]).toMatchObject({ FS: ';' });
  });

  it('reads `h` then a huge ; line as one column (the separator is not sniffed per line)', () => {
    expect(readCsvColumns('h\n' + 'a;'.repeat(50_000))).toEqual(['h']);
    expect(readSpy.mock.calls[0][1]).toMatchObject({ FS: ',' });
  });

  it.each([
    [',', 'Date,Description,Amount'],
    [';', 'Date;Description;Amount'],
    ['\t', 'Date\tDescription\tAmount'],
    ['|', 'Date|Description|Amount'],
  ])(
    'passes the detected separator %j to xlsx and stops after the row cap',
    (sep, header) => {
      readCsvColumns(header + '\n2026-12-01' + sep + 'X' + sep + '1\n');
      expect(readSpy).toHaveBeenCalledTimes(1);
      expect(readSpy.mock.calls[0][1]).toMatchObject({
        FS: sep,
        sheetRows: MAX_STATEMENT_ROWS + 2,
      });
    },
  );

  it('honours a single sep= hint for the four separators, and never passes it to xlsx', () => {
    const rows = parseCsvStatement(
      'sep=;\r\nDate;Description;Amount\r\n2026-12-01;X;-1.00\r\n',
      mapping,
    );
    expect(rows.map((r) => r.amountMilli)).toEqual([-1000]);
    const parsed = readSpy.mock.calls[0][0].toString('utf8');
    expect(parsed.startsWith('Date;')).toBe(true);
    expect(readSpy.mock.calls[0][1]).toMatchObject({ FS: ';' });

    expect(codeOf(() => readCsvColumns('sep=a\nDateaDescription\n'))).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    expect(codeOf(() => readCsvColumns('sep=,\n<table><tr><td>x'))).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    expect(readSpy).toHaveBeenCalledTimes(1);
  });

  it('still reads CRLF, CR-only, ;, tab and | separated statements', () => {
    for (const [sep, eol] of [
      [',', '\r\n'],
      [',', '\r'],
      [';', '\n'],
      ['\t', '\n'],
      ['|', '\r\n'],
    ]) {
      const csv = [
        ['Date', 'Description', 'Amount'],
        ['2026-12-01', 'COFFEE', '-4.50'],
        ['2026-12-02', 'DEPOSIT', '15.00'],
      ]
        .map((r) => r.join(sep))
        .join(eol);
      const rows = parseCsvStatement(csv + eol, mapping);
      expect(rows.map((r) => [r.date, r.amountMilli, r.description])).toEqual([
        ['2026-12-01', -4500, 'COFFEE'],
        ['2026-12-02', 15000, 'DEPOSIT'],
      ]);
    }
  });
});

describe('C1 CSV: other spreadsheet formats are refused', () => {
  const mapping = {
    dateColumn: 'Date',
    descriptionColumn: 'Description',
    amountMode: 'single' as const,
    amountColumn: 'Amount',
    dateFormat: 'YYYY-MM-DD' as const,
  };
  const refused = (content: string) =>
    codeOf(() => parseCsvStatement(content, mapping));

  it('refuses a SYLK file', () => {
    const sylk =
      'ID;PWXL;N;E\nB;Y1048576;X16384\nC;Y1;X1;K"Date"\nC;Y1;X2;K"Description"\nE\n';
    expect(refused(sylk)).toBe('BANK_FEED_FORMAT_UNKNOWN');
    expect(codeOf(() => readCsvColumns('\uFEFF  id;P\n'))).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
  });

  it('refuses an HTML table', () => {
    const html =
      '\n  <table><tr><td>Date</td><td>Description</td><td>Amount</td></tr></table>';
    expect(refused(html)).toBe('BANK_FEED_FORMAT_UNKNOWN');
  });

  it('refuses DIF, RTF, zip (xlsx) and OLE (xls) content', () => {
    expect(refused('{\\rtf1\\ansi Date,Amount}')).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
    expect(refused('TABLE\n0,1\n"EXCEL"\n')).toBe('BANK_FEED_FORMAT_UNKNOWN');
    expect(refused('PK\u0003\u0004rest')).toBe('BANK_FEED_FORMAT_UNKNOWN');
    expect(refused('\u00d0\u00cf\u0011\u00e0\u00a1\u00b1\u001a\u00e1')).toBe(
      'BANK_FEED_FORMAT_UNKNOWN',
    );
  });

  it('still reads a normal CSV that starts with a quoted header', () => {
    expect(
      readCsvColumns('"Date","Description","Amount"\n2026-12-01,X,1\n'),
    ).toEqual(['Date', 'Description', 'Amount']);
  });

  it('refuses a sheet whose declared range is huge before it is expanded', () => {
    expect(
      codeOf(() => assertSheetBounds({ '!ref': 'A1:B2000000' } as any)),
    ).toBe('BANK_FEED_TOO_MANY_ROWS');
    expect(codeOf(() => assertSheetBounds({ '!ref': 'A1:XFD2' } as any))).toBe(
      'BANK_FEED_TOO_MANY_COLUMNS',
    );
    expect(
      codeOf(() => assertSheetBounds({ '!ref': 'A1:C10' } as any)),
    ).toBeNull();
  });
});

describe('C1 de-dup keys', () => {
  it('uses FITID when present and a content hash otherwise', () => {
    const rows = assignDedupeKeys([
      {
        date: '2026-11-03',
        amountMilli: -4500,
        description: 'COFFEE',
        fitid: 'F1',
      },
      { date: '2026-11-03', amountMilli: -4500, description: 'COFFEE' },
      { date: '2026-11-03', amountMilli: -4500, description: ' coffee ' },
      { date: '2026-11-04', amountMilli: -4500, description: 'COFFEE' },
    ]);
    expect(rows[0].dedupeKey).toBe('fitid:F1');
    expect(rows[1].dedupeKey).toMatch(/^h:[0-9a-f]{64}$/);
    // Same content twice in one file: two distinct keys (occurrence number).
    expect(rows[2].dedupeKey).not.toBe(rows[1].dedupeKey);
    expect(rows[3].dedupeKey).not.toBe(rows[1].dedupeKey);
  });

  it('is stable: re-reading the same file gives the same keys', () => {
    const input = [
      { date: '2026-11-03', amountMilli: -4500, description: 'COFFEE' },
      { date: '2026-11-03', amountMilli: -4500, description: 'COFFEE' },
    ];
    expect(assignDedupeKeys(input).map((r) => r.dedupeKey)).toEqual(
      assignDedupeKeys(input).map((r) => r.dedupeKey),
    );
  });
});
