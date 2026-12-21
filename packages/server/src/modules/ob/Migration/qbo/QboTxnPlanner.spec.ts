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
      ',,,,,,',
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

  it('shortens a memo or description over 255 characters and says so', () => {
    const rows = plan('journal-entries', [
      'Journal no,Date,Account,Debit,Credit,Description,Memo',
      `J1,2025-01-01,Checking,5.00,,${'é'.repeat(256)},${'m'.repeat(300)}`,
      `J1,2025-01-01,Sales,,5.00,${'🎵'.repeat(255)},`,
    ]);
    expect(codes(rows)).toEqual([[]]);
    const [first, second] = rows[0].doc.lines;
    expect(first.description).toBe(`${'é'.repeat(254)}…`);
    expect(second.description).toBe('🎵'.repeat(255));
    expect(rows[0].doc.memo).toBe(`${'m'.repeat(254)}…`);
    expect(rows[0].warnings).toEqual([
      'The memo is longer than 255 characters and will be shortened.',
      'Row 2: the description is longer than 255 characters and will be shortened.',
    ]);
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
    // G38 slice 2: other tax columns are reported per row as not imported.
    expect(rows[2].warnings).toEqual([
      'Row 4: tax "8.25%" not imported; add a Tax code column naming a tax rate to import tax.',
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

describe('planTxnRows: review fixes', () => {
  it('never drops a continuation line that has money but no account or item', () => {
    const jr = plan('journal-entries', [
      'Journal no,Date,Account,Debit,Credit',
      'J1,2025-01-01,Checking,300.00,',
      ',,Sales,,250.00',
      ',,,,50.00',
    ]);
    expect(jr[0].rows).toEqual([2, 3, 4]);
    expect(codes(jr)).toEqual([['ACCOUNT_NOT_FOUND']]);

    const ex = plan('expenses', [
      'Ref no,Date,Payment account,Expense account,Amount',
      'EXP-1,2025-01-20,Checking,Office Supplies,50.00',
      ',,,,25.25',
    ]);
    expect(ex[0].rows).toEqual([2, 3]);
    expect(codes(ex)).toEqual([['ACCOUNT_NOT_FOUND']]);

    const sr = plan('estimates', [
      'Num,Customer,Date,Product/Service,Qty,Rate,Amount',
      'E-1,Lakeside Cafe,2025-03-01,Consulting,1,10.00,10.00',
      ',,,,2,,',
    ]);
    expect(sr[0].rows).toEqual([2, 3]);
    expect(codes(sr)[0]).toContain('ITEM_NOT_FOUND');
  });

  it('skips a QuickBooks Journal report total row that matches the running totals', () => {
    const rows = plan('journal-entries', [
      'Journal no,Date,Account,Name,Description,Debit,Credit',
      'J1,2025-01-01,Checking,,,300.00,',
      ',,Sales,,,,250.00',
      ',,Owner Equity,,,,50.00',
      ',,,,,300.00,300.00',
      'J2,2025-01-02,Checking,,,"1,000.50",',
      ',,Sales,,,,1000.5',
      ',,,,,"$1,000.50",$1000.50',
    ]);
    expect(codes(rows)).toEqual([[], []]);
    expect(rows.map((r) => r.rows)).toEqual([
      [2, 3, 4],
      [6, 7],
    ]);
    expect(rows[0].doc.lines).toHaveLength(3);
    expect(rows[1].doc.totalCents).toBe(100050);
  });

  it('compares a total row with totals that include lines added after an earlier non-matching row', () => {
    const rows = plan('journal-entries', [
      'Journal no,Date,Account,Debit,Credit',
      'J1,2025-01-01,Checking,100.00,',
      ',,,40.00,',
      ',,Sales,,140.00',
      ',,,140.00,140.00',
      'J2,2025-01-02,Checking,10.00,',
      ',,Sales,,abc',
      ',,,10.00,0.00',
    ]);
    expect(rows.map((r) => r.rows)).toEqual([
      [2, 3, 4],
      [6, 7, 8],
    ]);
    expect(codes(rows)[0]).toContain('ACCOUNT_NOT_FOUND');
    expect(codes(rows)[1]).toContain('ACCOUNT_NOT_FOUND');
  });

  it('still refuses a money row without an account that does not match the totals', () => {
    const rows = plan('journal-entries', [
      'Journal no,Date,Account,Debit,Credit',
      'J1,2025-01-01,Checking,300.00,',
      ',,Sales,,300.00',
      ',,,300.00,300.01',
    ]);
    expect(rows[0].rows).toEqual([2, 3, 4]);
    expect(codes(rows)[0]).toContain('ACCOUNT_NOT_FOUND');
  });

  it('refuses an expense row with a repeated amount and no account (no running-total skip)', () => {
    const rows = plan('expenses', [
      'Ref no,Date,Payment account,Expense account,Amount',
      'EXP-1,2025-01-20,Checking,Office Supplies,100.00',
      ',,,,100.00',
    ]);
    expect(rows[0].rows).toEqual([2, 3]);
    expect(codes(rows)[0]).toContain('ACCOUNT_NOT_FOUND');
  });

  it('refuses a sales document row with a repeated amount and no item (no running-total skip)', () => {
    const rows = plan('estimates', [
      'Num,Customer,Date,Product/Service,Amount',
      'E-1,Lakeside Cafe,2025-03-01,Consulting,100.00',
      ',,,,100.00',
    ]);
    expect(rows[0].rows).toEqual([2, 3]);
    expect(codes(rows)[0]).toContain('ITEM_NOT_FOUND');
  });

  it('keeps a line whose item is named "Total ..."', () => {
    const idx = index({
      items: [
        { id: 70, name: 'Consulting', sellable: true },
        { id: 72, name: 'Total care plan', sellable: true },
      ],
    });
    const rows = plan(
      'estimates',
      [
        'Num,Customer,Date,Product/Service,Amount',
        'E-1,Lakeside Cafe,2025-03-01,Consulting,10.00',
        ',,,Total care plan,5.00',
        'E-2,Lakeside Cafe,2025-03-01,Total care plan,7.00',
      ],
      idx,
    );
    expect(codes(rows)).toEqual([[], []]);
    expect(rows[0].doc.lines.map((l) => l.itemId)).toEqual([70, 72]);
    expect(rows[1].doc.lines.map((l) => l.itemId)).toEqual([72]);
  });

  it('checks the contact type on A/R and A/P lines', () => {
    const idx = index({
      accounts: [
        ...index().accounts,
        {
          id: 8,
          name: 'A/P',
          fullName: 'A/P',
          accountType: 'accounts-payable',
        },
      ],
    });
    const rows = plan(
      'journal-entries',
      [
        'Journal no,Date,Account,Debit,Credit,Name',
        'J1,2025-01-01,Accounts Receivable (A/R),5.00,,Paper Supply Co',
        'J1,2025-01-01,Sales,,5.00,',
        'J2,2025-01-01,Checking,5.00,,',
        'J2,2025-01-01,A/P,,5.00,Lakeside Cafe',
        'J3,2025-01-01,Checking,5.00,,',
        'J3,2025-01-01,A/P,,5.00,Paper Supply Co',
      ],
      idx,
    );
    expect(codes(rows)).toEqual([
      ['CONTACT_TYPE_MISMATCH'],
      ['CONTACT_TYPE_MISMATCH'],
      [],
    ]);
    expect(rows[2].doc.lines[1].contactId).toBe(60);
  });

  it('refuses inactive accounts and items', () => {
    const idx = index();
    idx.accounts = idx.accounts.map((a) =>
      a.id === 2 ? { ...a, active: false } : a,
    );
    idx.items = [{ id: 70, name: 'Consulting', sellable: true, active: false }];
    const ex = plan(
      'expenses',
      [
        'Ref no,Date,Payment account,Expense account,Amount',
        'EXP-1,2025-01-20,Checking,Office Supplies,1.00',
      ],
      idx,
    );
    expect(codes(ex)).toEqual([['ACCOUNT_INACTIVE']]);
    const cm = plan(
      'credit-memos',
      [
        'Num,Customer,Date,Product/Service,Amount',
        'CM-1,Lakeside Cafe,2025-03-01,Consulting,1.00',
      ],
      idx,
    );
    expect(codes(cm)).toEqual([['ITEM_INACTIVE']]);
  });

  it('guards qty × rate and totals against unsafe integers', () => {
    const rows = plan('estimates', [
      'Num,Customer,Date,Product/Service,Qty,Rate',
      'E-1,Lakeside Cafe,2025-03-01,Consulting,999999999,99999999999.00',
    ]);
    expect(codes(rows)[0]).toContain('AMOUNT_TOO_LARGE');
  });

  it('reserves the opening-balance journal number', () => {
    const rows = plan('journal-entries', [
      'Journal no,Date,Account,Debit,Credit',
      'Opening-Balance,2025-01-01,Checking,1.00,',
      'Opening-Balance,2025-01-01,Sales,,1.00',
    ]);
    expect(codes(rows)).toEqual([['NUMBER_RESERVED']]);
  });
});
