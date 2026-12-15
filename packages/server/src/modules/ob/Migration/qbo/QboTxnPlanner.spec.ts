import { readSheetWithSpec } from './QboSheet';
import { TXN_COLUMNS, TxnResource } from './QboTxnColumns';
import { TxnIndex, parseScaled, planTxnRows } from './QboTxnPlanner';

const acct = (id: number, fullName: string, accountType: string) => ({
  id,
  name: fullName.split(':').pop(),
  fullName,
  accountType,
});

const index = (over: Partial<TxnIndex> = {}): TxnIndex => ({
  links: new Map(),
  accounts: [
    acct(1, 'Checking', 'bank'),
    acct(2, 'Office Supplies', 'expense'),
    acct(3, 'Sales', 'income'),
    acct(4, 'Accounts Receivable (A/R)', 'accounts-receivable'),
    acct(5, 'Travel:Meals', 'expense'),
    acct(6, 'Undeposited Funds', 'other-current-asset'),
    acct(7, 'Owner Equity', 'equity'),
  ],
  customers: [
    { id: 50, displayName: 'Lakeside Cafe', fullName: 'Lakeside Cafe' },
  ],
  vendors: [
    { id: 60, displayName: 'Paper Supply Co', fullName: 'Paper Supply Co' },
  ],
  items: [
    { id: 70, name: 'Consulting', sellable: true },
    { id: 71, name: 'Packaging', sellable: false },
  ],
  documentNumbers: new Map(),
  openingBalanceDate: null,
  ...over,
});

const plan = (resource: TxnResource, lines: string[], idx = index()) =>
  planTxnRows(
    resource,
    readSheetWithSpec(TXN_COLUMNS[resource], Buffer.from(lines.join('\n')))
      .rows,
    idx,
  );

const codes = (rows: ReturnType<typeof plan>) =>
  rows.map((r) => r.errors.map((e) => e.code));

describe('parseScaled', () => {
  it('parses fixed decimals without rounding', () => {
    expect(parseScaled('1,234.56', 2)).toBe(123456);
    expect(parseScaled('$0.10', 2)).toBe(10);
    expect(parseScaled('(12.5)', 2)).toBe(-1250);
    expect(parseScaled('-3', 4)).toBe(-30000);
    expect(parseScaled('1.2500', 2)).toBe(125);
    expect(parseScaled('', 2)).toBeNull();
    expect(parseScaled('1.005', 2)).toBe('precision');
    expect(parseScaled('abc', 2)).toBe('invalid');
    expect(parseScaled(19.99, 2)).toBe(1999);
    expect(parseScaled(0.001, 2)).toBe('precision');
  });
});

describe('planTxnRows: journal entries', () => {
  it('groups lines by number and by continuation rows, and checks balance', () => {
    const rows = plan('journal-entries', [
      'Journal no,Journal date,Account,Debits,Credits,Description,Name',
      'JE-1,01/15/2025,Office Supplies,120.50,,Paper,',
      'JE-1,01/15/2025,Checking,,120.50,,',
      'JE-2,01/16/2025,Checking,300.00,,,',
      ',,Sales,,250.00,,',
      ',,,300.00,300.00,,',
      ',,Owner Equity,,50.00,,',
    ]);
    expect(rows.map((r) => [r.key, r.rows, r.action])).toEqual([
      ['JE-1', [2, 3], 'create'],
      ['JE-2', [4, 5, 7], 'create'],
    ]);
    expect(codes(rows)).toEqual([[], []]);
    expect(
      rows[0].doc.lines.map((l) => [l.accountId, l.debitCents, l.creditCents]),
    ).toEqual([
      [2, 12050, 0],
      [1, 0, 12050],
    ]);
    expect(rows[1].data.totalCents).toBe(30000);
  });

  it('rejects unbalanced, one-sided, single-line and A/R lines without a name', () => {
    const rows = plan('journal-entries', [
      'Journal no,Date,Account,Debit,Credit,Name',
      'J1,2025-01-01,Checking,10.00,,',
      'J1,2025-01-01,Sales,,9.99,',
      'J2,2025-01-01,Checking,5.00,5.00,',
      'J2,2025-01-01,Sales,,,',
      'J3,2025-01-01,Checking,5.00,,',
      'J4,2025-01-01,Accounts Receivable (A/R),5.00,,',
      'J4,2025-01-01,Sales,,5.00,',
      'J5,2025-01-01,Nowhere,1.00,,Nobody',
      'J5,2025-01-01,Sales,,1.001,',
    ]);
    expect(codes(rows)).toEqual([
      ['JOURNAL_UNBALANCED'],
      ['LINE_DEBIT_CREDIT', 'LINE_DEBIT_CREDIT'],
      ['JOURNAL_TOO_FEW_LINES', 'JOURNAL_UNBALANCED'],
      ['CONTACT_REQUIRED'],
      [
        'ACCOUNT_NOT_FOUND',
        'CONTACT_NOT_FOUND',
        'AMOUNT_INVALID',
        'LINE_DEBIT_CREDIT',
        'JOURNAL_UNBALANCED',
      ],
    ]);
    expect(rows.every((r) => r.action === null && r.doc === undefined)).toBe(
      true,
    );
  });

  it('accepts the A/R line with a customer, refuses other transaction types and header conflicts', () => {
    const rows = plan('journal-entries', [
      'Date,Transaction type,Num,Name,Account,Debit,Credit',
      '2025-01-01,Journal Entry,J4,Lakeside Cafe,Accounts Receivable (A/R),5.00,',
      ',,,,Sales,,5.00',
      '2025-01-02,Invoice,1001,Lakeside Cafe,Sales,,5.00',
      ',,,,Checking,5.00,',
      '2025-01-03,Journal Entry,J6,,Checking,1.00,',
      '2025-01-04,Journal Entry,J6,,Sales,,1.00',
    ]);
    expect(codes(rows)).toEqual([
      [],
      ['UNSUPPORTED_TRANSACTION_TYPE'],
      ['HEADER_CONFLICT'],
    ]);
    expect(rows[0].doc.lines[0].contactId).toBe(50);
  });

  it('plans an update for a linked number and refuses a number used by an unlinked journal', () => {
    const file = [
      'Journal no,Date,Account,Debit,Credit',
      'J1,2025-01-01,Checking,1.00,',
      'J1,2025-01-01,Sales,,1.00',
      'J2,2025-01-01,Checking,1.00,',
      'J2,2025-01-01,Sales,,1.00',
    ];
    const rows = plan(
      'journal-entries',
      file,
      index({
        links: new Map([['J1', 900]]),
        documentNumbers: new Map([
          ['j1', 900],
          ['j2', 901],
        ]),
      }),
    );
    expect(rows.map((r) => [r.action, r.entityId])).toEqual([
      ['update', 900],
      [null, undefined],
    ]);
    expect(codes(rows)[1]).toEqual(['DOCUMENT_NUMBER_EXISTS']);
  });

  it('warns when dated on or before the opening balance date', () => {
    const rows = plan(
      'journal-entries',
      [
        'Journal no,Date,Account,Debit,Credit',
        'J1,2024-12-31,Checking,1.00,',
        'J1,2024-12-31,Sales,,1.00',
      ],
      index({ openingBalanceDate: '2024-12-31' }),
    );
    expect(rows[0].errors).toEqual([]);
    expect(rows[0].warnings[0]).toMatch(/opening balance date/);
  });
});

describe('planTxnRows: expenses', () => {
  it('builds split expenses, derives a key without a ref no and validates accounts', () => {
    const rows = plan('expenses', [
      'Ref no,Payment date,Payment account,Payee,Expense account,Amount,Description',
      'EXP-1,01/20/2025,Checking,Paper Supply Co,Office Supplies,50.00,Toner',
      'EXP-1,01/20/2025,Checking,Paper Supply Co,Meals,25.25,Lunch',
      ',01/21/2025,Checking,,Office Supplies,10.00,',
      'EXP-3,01/22/2025,Sales,Unknown Vendor,Office Supplies,0,',
    ]);
    expect(rows.map((r) => r.key)).toEqual([
      'EXP-1',
      '2025-01-21||Checking|10.00',
      'EXP-3',
    ]);
    expect(codes(rows)).toEqual([
      [],
      [],
      ['PAYMENT_ACCOUNT_INVALID', 'PAYEE_NOT_FOUND', 'AMOUNT_INVALID'],
    ]);
    expect(rows[0].doc).toMatchObject({
      paymentAccountId: 1,
      payeeId: 60,
      totalCents: 7525,
    });
    expect(rows[0].doc.lines.map((l) => [l.accountId, l.amountCents])).toEqual([
      [2, 5000],
      [5, 2525],
    ]);
  });

  it('refuses two expenses that would share a derived key', () => {
    const rows = plan('expenses', [
      'Date,Payment account,Account,Amount',
      '2025-01-21,Checking,Office Supplies,10.00',
      '2025-01-21,Checking,Office Supplies,10.00',
    ]);
    expect(codes(rows)).toEqual([[], ['DUPLICATE_KEY']]);
  });
});

describe('planTxnRows: sales documents', () => {
  it('computes line amounts in integer cents and checks qty × rate', () => {
    const rows = plan('sales-receipts', [
      'Sales receipt no,Customer,Sales receipt date,Deposit to,Product/Service,Qty,Rate,Amount',
      'SR-1,Lakeside Cafe,2025-02-01,Checking,Consulting,2,40.00,80.00',
      'SR-1,Lakeside Cafe,2025-02-01,Checking,Consulting,1.5,,15.00',
      'SR-2,Lakeside Cafe,2025-02-01,Sales,Consulting,3,1.00,4.00',
      'SR-3,Lakeside Cafe,2025-02-01,Checking,Packaging,0.5,0.01,',
    ]);
    expect(codes(rows)).toEqual([
      [],
      ['DEPOSIT_ACCOUNT_INVALID', 'LINE_AMOUNT_MISMATCH'],
      ['ITEM_NOT_SELLABLE', 'LINE_AMOUNT_NOT_EXACT'],
    ]);
    expect(
      rows[0].doc.lines.map((l) => [l.qtyUnits, l.rateCents, l.amountCents]),
    ).toEqual([
      [20000, 4000, 8000],
      [15000, 1000, 1500],
    ]);
    expect(rows[0].doc).toMatchObject({
      customerId: 50,
      depositAccountId: 1,
      totalCents: 9500,
    });
  });

  it('estimates default the expiration date; tax columns warn; unknown customers and items are errors', () => {
    const rows = plan('estimates', [
      'Estimate no,Customer,Estimate date,Expiration date,Product/Service,Rate,Tax',
      'E-1,Lakeside Cafe,2025-03-01,,Consulting,100.00,',
      'E-2,Nobody,2025-03-01,2025-02-01,Widget,1.00,TAX',
      'E-3,Lakeside Cafe,2025-03-01,,Consulting,10.00,8.25%',
    ]);
    expect(codes(rows)).toEqual([
      [],
      ['CUSTOMER_NOT_FOUND', 'DATE_INVALID', 'ITEM_NOT_FOUND'],
      [],
    ]);
    expect(rows[0].doc.expirationDate).toBe('2025-03-01');
    expect(rows[2].warnings).toEqual([
      'Sales tax columns are not imported; lines are imported without tax.',
    ]);
  });

  it('credit memos need a number and a positive total', () => {
    const rows = plan('credit-memos', [
      'Credit memo no,Customer,Date,Product/Service,Amount',
      ',Lakeside Cafe,2025-03-01,Consulting,15.00',
      'CM-2,Lakeside Cafe,2025-03-01,Consulting,0',
    ]);
    expect(codes(rows)).toEqual([['NUMBER_REQUIRED'], ['TOTAL_NOT_POSITIVE']]);
  });
});
