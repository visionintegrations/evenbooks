import { readSheetWithSpec } from './QboSheet';
import { TXN_COLUMNS, TxnResource } from './QboTxnColumns';
import {
  OpenDoc,
  TxnIndex,
  importJournalNumber,
  planTxnRows,
} from './QboTxnPlanner';

/** Evenbooks G38 slice 2 (design m8-g38-import.md, "Slice 2"). */

const acct = (id: number, fullName: string, accountType: string) => ({
  id,
  name: fullName.split(':').pop(),
  fullName,
  accountType,
});

const doc = (over: Partial<OpenDoc> & Pick<OpenDoc, 'id' | 'number'>) => ({
  contactId: 50,
  dueCents: 10000,
  payable: true,
  ...over,
});

const index = (over: Partial<TxnIndex> = {}): TxnIndex => ({
  links: new Map(),
  accounts: [
    acct(1, 'Checking', 'bank'),
    acct(2, 'Office Supplies', 'expense'),
    acct(3, 'Sales', 'income'),
    acct(6, 'Undeposited Funds', 'other-current-asset'),
    acct(8, 'Visa', 'credit-card'),
  ],
  customers: [
    { id: 50, displayName: 'Lakeside Cafe', fullName: 'Lakeside Cafe' },
    { id: 51, displayName: 'Hilltop Bakery', fullName: 'Hilltop Bakery' },
  ],
  vendors: [
    { id: 60, displayName: 'Paper Supply Co', fullName: 'Paper Supply Co' },
    { id: 61, displayName: 'Ink Depot', fullName: 'Ink Depot' },
  ],
  items: [
    { id: 70, name: 'Consulting', sellable: true, purchasable: false },
    { id: 72, name: 'Paper', sellable: false, purchasable: true },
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

const PAY_HEAD = 'Payment no,Date,Customer,Deposit to,Invoice no,Amount';

describe('payments received', () => {
  const invoices = index({
    openDocs: [
      doc({ id: 900, number: 'INV-1', dueCents: 10000 }),
      doc({ id: 901, number: 'INV-2', dueCents: 5000 }),
      doc({ id: 902, number: 'INV-3', contactId: 51 }),
      doc({ id: 903, number: 'INV-4', payable: false }),
    ],
  });

  it('groups lines by payment number and applies each to its invoice', () => {
    const rows = plan(
      'payments-received',
      [
        PAY_HEAD,
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,70.00',
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-2,50.00',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0]).toMatchObject({ key: 'P-1', action: 'create' });
    expect(rows[0].doc).toMatchObject({
      customerId: 50,
      depositAccountId: 1,
      totalCents: 12000,
      lines: [
        { docId: 900, amountCents: 7000 },
        { docId: 901, amountCents: 5000 },
      ],
    });
  });

  it('refuses a payment that exceeds the open balance, also across payments in one file', () => {
    const rows = plan(
      'payments-received',
      [
        PAY_HEAD,
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,70.00',
        'P-2,2025-04-02,Lakeside Cafe,Checking,INV-1,30.01',
        'P-3,2025-04-03,Lakeside Cafe,Checking,INV-1,30.00',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([[], ['PAYMENT_EXCEEDS_BALANCE'], []]);
    expect(rows[1].errors[0].message).toContain(
      '30.00 still open on invoice INV-1',
    );
    expect(rows[1].doc).toBeUndefined();
  });

  it('on re-import, counts what the linked payment already applies', () => {
    const idx = index({
      ...invoices,
      openDocs: [doc({ id: 900, number: 'INV-1', dueCents: 3000 })],
      links: new Map([['P-1', 500]]),
      appliedByLinked: new Map([[500, new Map([[900, 7000]])]]),
    });
    const again = plan(
      'payments-received',
      [PAY_HEAD, 'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,70.00'],
      idx,
    );
    expect(codes(again)).toEqual([[]]);
    expect(again[0]).toMatchObject({ action: 'update', entityId: 500 });
    const more = plan(
      'payments-received',
      [PAY_HEAD, 'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,100.01'],
      idx,
    );
    expect(codes(more)).toEqual([['PAYMENT_EXCEEDS_BALANCE']]);
  });

  it('adds back what a linked payment applies only when that payment is valid', () => {
    const idx = index({
      ...invoices,
      openDocs: [doc({ id: 900, number: 'INV-1', dueCents: 3000 })],
      links: new Map([['P-1', 500]]),
      appliedByLinked: new Map([[500, new Map([[900, 7000]])]]),
    });
    const rows = plan(
      'payments-received',
      [
        PAY_HEAD,
        'P-1,2025-04-01,Lakeside Cafe,Visa,INV-1,70.00',
        'P-2,2025-04-02,Lakeside Cafe,Checking,INV-1,50.00',
      ],
      idx,
    );
    // P-1 is refused (account type), so its 70.00 stays applied and only 30.00 is open for P-2.
    expect(codes(rows)).toEqual([
      ['DEPOSIT_ACCOUNT_INVALID'],
      ['PAYMENT_EXCEEDS_BALANCE'],
    ]);
  });

  it('picks the invoice of the payment customer when two invoices share a number', () => {
    const idx = index({
      openDocs: [
        doc({ id: 910, number: 'DUP', contactId: 51 }),
        doc({ id: 911, number: 'DUP', contactId: 50 }),
      ],
    });
    const rows = plan(
      'payments-received',
      [PAY_HEAD, 'P-1,2025-04-01,Lakeside Cafe,Checking,DUP,10.00'],
      idx,
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc.lines[0].docId).toBe(911);
  });

  it('checks the invoice, its customer, delivery, duplicates and account type', () => {
    const rows = plan(
      'payments-received',
      [
        PAY_HEAD,
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-9,10.00',
        'P-2,2025-04-01,Lakeside Cafe,Checking,INV-3,10.00',
        'P-3,2025-04-01,Lakeside Cafe,Checking,INV-4,10.00',
        'P-4,2025-04-01,Lakeside Cafe,Checking,INV-1,10.00',
        'P-4,2025-04-01,Lakeside Cafe,Checking,INV-1,5.00',
        'P-5,2025-04-01,Lakeside Cafe,Visa,INV-2,10.00',
        'P-6,2025-04-01,Lakeside Cafe,Checking,,10.00',
        'P-7,2025-04-01,Lakeside Cafe,Checking,INV-2,0',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([
      ['INVOICE_NOT_FOUND'],
      ['INVOICE_CUSTOMER_MISMATCH'],
      ['INVOICE_NOT_DELIVERED'],
      ['DUPLICATE_APPLICATION'],
      ['DEPOSIT_ACCOUNT_INVALID'],
      // Slice 3: an amount without an invoice is kept as customer credit.
      [],
      ['AMOUNT_INVALID'],
    ]);
  });

  it('never drops a continuation row that names an invoice', () => {
    const rows = plan(
      'payments-received',
      [
        PAY_HEAD,
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,10.00',
        ',,,,INV-2,',
      ],
      invoices,
    );
    expect(rows[0].rows).toEqual([2, 3]);
    expect(codes(rows)).toEqual([['AMOUNT_INVALID']]);
  });

  it('keys a payment without a number on date, customer, account, ref no and total', () => {
    const rows = plan(
      'payments-received',
      [
        'Date,Customer,Deposit to,Ref no,Invoice no,Amount',
        '2025-04-01,Lakeside Cafe,Undeposited Funds,CHK 1001,INV-1,25.00',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].key).toBe(
      '2025-04-01|Lakeside Cafe|Undeposited Funds|CHK 1001|25.00',
    );
    expect(rows[0].doc.referenceNo).toBe('CHK 1001');
  });
});

describe('bill payments', () => {
  const bills = index({
    openDocs: [
      doc({ id: 800, number: '1001', contactId: 60, dueCents: 6000 }),
      doc({ id: 801, number: '1001', contactId: 61, dueCents: 9000 }),
      doc({ id: 802, number: 'D-1', contactId: 60, payable: false }),
    ],
  });
  const HEAD = 'Check no,Date,Vendor,Payment account,Bill no,Amount';

  it('finds the bill by vendor and number and refuses more than is due', () => {
    const rows = plan(
      'bill-payments',
      [
        HEAD,
        'C-1,2025-05-01,Paper Supply Co,Checking,1001,60.00',
        'C-2,2025-05-01,Ink Depot,Checking,1001,90.01',
        'C-3,2025-05-01,Paper Supply Co,Checking,D-1,1.00',
        'C-4,2025-05-01,Paper Supply Co,Visa,1001,1.00',
      ],
      bills,
    );
    expect(codes(rows)).toEqual([
      [],
      ['PAYMENT_EXCEEDS_BALANCE'],
      ['BILL_NOT_OPEN'],
      ['PAYMENT_ACCOUNT_INVALID'],
    ]);
    expect(rows[0].doc).toMatchObject({
      vendorId: 60,
      paymentAccountId: 1,
      lines: [{ docId: 800, amountCents: 6000 }],
    });
  });

  it('reports a bill number the vendor does not have', () => {
    const rows = plan(
      'bill-payments',
      [HEAD, 'C-1,2025-05-01,Ink Depot,Checking,D-1,1.00'],
      bills,
    );
    expect(codes(rows)).toEqual([['BILL_NOT_FOUND']]);
  });
});

describe('vendor credits', () => {
  it('needs a vendor and purchasable items, and opens through item lines', () => {
    const rows = plan('vendor-credits', [
      'Vendor credit no,Vendor,Date,Ref no,Product/Service,Qty,Rate',
      'VC-1,Paper Supply Co,2025-06-01,R-9,Paper,2,6.00',
      'VC-2,Nobody,2025-06-01,,Consulting,1,5.00',
    ]);
    expect(codes(rows)).toEqual([
      [],
      ['VENDOR_NOT_FOUND', 'ITEM_NOT_PURCHASABLE'],
    ]);
    expect(rows[0].doc).toMatchObject({
      vendorId: 60,
      referenceNo: 'R-9',
      totalCents: 1200,
      lines: [{ itemId: 72, qtyUnits: 20000, rateCents: 600 }],
    });
  });
});

describe('journal entries without a number', () => {
  it('splits a flat file at each balance point on the same date', () => {
    const rows = plan('journal-entries', [
      'Date,Account,Debit,Credit',
      '2025-01-15,Office Supplies,10.00,',
      '2025-01-15,Checking,,10.00',
      '2025-01-15,Office Supplies,20.00,',
      '2025-01-15,Checking,,5.00',
      '2025-01-15,Sales,,15.00',
      '2025-01-16,Office Supplies,10.00,',
      '2025-01-16,Checking,,10.00',
    ]);
    expect(codes(rows)).toEqual([[], [], []]);
    expect(rows.map((r) => r.rows)).toEqual([
      [2, 3],
      [4, 5, 6],
      [7, 8],
    ]);
    expect(rows[0].key).toMatch(/^je:2025-01-15:1000:[0-9a-f]{16}$/);
    expect(rows[2].key).toMatch(/^je:2025-01-16:1000:/);
    expect(rows[0].key).not.toBe(rows[2].key);
    expect(rows[0].doc.number).toBeUndefined();
  });

  it('with journal auto-numbering off, gives each entry a stable IMP- number from its key', () => {
    const lines = [
      'Date,Account,Debit,Credit',
      '2025-01-15,Office Supplies,10.00,',
      '2025-01-15,Checking,,10.00',
      '2025-01-15,Office Supplies,10.00,',
      '2025-01-15,Checking,,10.00',
    ];
    const idx = index({ journalAutoNumber: false });
    const rows = plan('journal-entries', lines, idx);
    expect(codes(rows)).toEqual([[], []]);
    const numbers = rows.map((r) => r.doc.number);
    expect(numbers[0]).toBe(importJournalNumber(rows[0].key));
    expect(numbers[0]).toMatch(/^IMP-[0-9A-F]{10}$/);
    expect(numbers[1]).not.toBe(numbers[0]);
    expect(rows.map((r) => r.data.number)).toEqual(numbers);
    expect(
      plan('journal-entries', lines, idx).map((r) => r.doc.number),
    ).toEqual(numbers);
  });

  it('refuses a generated IMP- number used by a journal not imported from this source', () => {
    const lines = [
      'Date,Account,Debit,Credit',
      '2025-01-15,Office Supplies,10.00,',
      '2025-01-15,Checking,,10.00',
    ];
    const key = plan('journal-entries', lines)[0].key;
    const taken = new Map([[importJournalNumber(key).toLowerCase(), 99]]);
    const refused = plan(
      'journal-entries',
      lines,
      index({ journalAutoNumber: false, documentNumbers: taken }),
    );
    expect(codes(refused)).toEqual([['DOCUMENT_NUMBER_EXISTS']]);
    const relinked = plan(
      'journal-entries',
      lines,
      index({
        journalAutoNumber: false,
        documentNumbers: taken,
        links: new Map([[key, 99]]),
      }),
    );
    expect(codes(relinked)).toEqual([[]]);
    expect(relinked[0].action).toBe('update');
    // Already imported: the edit keeps the journal's number, whatever the setting was then.
    expect(relinked[0].doc.number).toBeUndefined();
  });

  it('keeps report layout (continuation rows without a date) and gives identical entries distinct stable keys', () => {
    const lines = [
      'Num,Date,Account,Debit,Credit',
      ',2025-01-15,Office Supplies,10.00,',
      ',,Checking,,10.00',
      ',2025-01-15,Office Supplies,10.00,',
      ',,Checking,,10.00',
    ];
    const rows = plan('journal-entries', lines);
    expect(codes(rows)).toEqual([[], []]);
    expect(rows[1].key).toBe(`${rows[0].key}#2`);
    expect(plan('journal-entries', lines).map((r) => r.key)).toEqual(
      rows.map((r) => r.key),
    );
  });

  it('an unbalanced flat entry is still refused', () => {
    const rows = plan('journal-entries', [
      'Date,Account,Debit,Credit',
      '2025-01-15,Office Supplies,10.00,',
      '2025-01-15,Checking,,9.00',
    ]);
    expect(codes(rows)).toEqual([['JOURNAL_UNBALANCED']]);
  });
});

describe('tax, discount and class columns', () => {
  const tracked = index({
    salesTaxEnabled: true,
    taxRates: [
      { id: 5, code: 'CA', name: 'California', active: true },
      { id: 6, code: 'OLD', name: 'Old rate', active: false },
    ],
    tracking: [
      {
        id: 1,
        name: 'Class',
        modules: ['sale_receipts', 'manual_journals'],
        options: [
          { id: 11, name: 'Retail', active: true },
          { id: 12, name: 'Closed', active: false },
        ],
      },
    ],
  });
  const HEAD =
    'Sales receipt no,Customer,Date,Deposit to,Product/Service,Amount,Tax code,Class,Location,Discount';

  it('imports tax codes and classes the company has, and reports the rest per row', () => {
    const rows = plan(
      'sales-receipts',
      [
        HEAD,
        // Slice 3 imports the discount (DISCOUNT_WITH_TAX on a taxed receipt): none here.
        'SR-1,Lakeside Cafe,2025-02-02,Checking,Consulting,80.00,CA,Retail,North,',
        'SR-2,Lakeside Cafe,2025-02-02,Checking,Consulting,80.00,OLD,Closed,,0',
      ],
      tracked,
    );
    expect(codes(rows)).toEqual([
      [],
      ['CLASS_NOT_FOUND', 'TAX_RATE_NOT_FOUND'],
    ]);
    expect(rows[0].doc.lines[0]).toMatchObject({
      taxRateId: 5,
      trackingCategories: [{ categoryId: 1, optionId: 11 }],
    });
    expect(rows[0].warnings).toEqual([
      'Row 2: Location "North" not imported; the company has no Location list.',
    ]);
  });

  it('warns that tax is not imported while sales tax is off, and that a class is off for the type', () => {
    const rows = plan(
      'credit-memos',
      [
        'Credit memo no,Customer,Date,Product/Service,Amount,Tax code,Class',
        'CM-1,Lakeside Cafe,2025-02-03,Consulting,15.00,CA,Retail',
      ],
      { ...tracked, salesTaxEnabled: false },
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc.lines[0].taxRateId).toBeUndefined();
    expect(rows[0].warnings).toEqual([
      'Row 2: Class "Retail" not imported; Class is not turned on for credit memos.',
      'Row 2: tax "CA" not imported; sales tax is turned off.',
    ]);
  });

  it('puts classes on journal lines', () => {
    const rows = plan(
      'journal-entries',
      [
        'Journal no,Date,Account,Debit,Credit,Class',
        'JE-1,2025-01-15,Office Supplies,10.00,,Retail',
        'JE-1,2025-01-15,Checking,,10.00,',
      ],
      tracked,
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc.lines[0].trackingCategories).toEqual([
      { categoryId: 1, optionId: 11 },
    ]);
  });
});
