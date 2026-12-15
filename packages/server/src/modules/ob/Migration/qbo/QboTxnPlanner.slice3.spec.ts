import { readSheetWithSpec } from './QboSheet';
import { TXN_COLUMNS, TxnResource } from './QboTxnColumns';
import {
  OpenDoc,
  TxnIndex,
  importJournalNumber,
  planTxnRows,
} from './QboTxnPlanner';

/** Evenbooks G38 slice 3 (design m8-g38-import.md, "Slice 3"). */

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
  ],
  customers: [
    { id: 50, displayName: 'Lakeside Cafe', fullName: 'Lakeside Cafe' },
    { id: 51, displayName: 'Hilltop Bakery', fullName: 'Hilltop Bakery' },
  ],
  vendors: [
    { id: 60, displayName: 'Paper Supply Co', fullName: 'Paper Supply Co' },
  ],
  items: [
    { id: 70, name: 'Consulting', sellable: true, purchasable: false },
    { id: 72, name: 'Paper', sellable: false, purchasable: true },
  ],
  documentNumbers: new Map(),
  openingBalanceDate: null,
  ...over,
});

const plan = (resource: TxnResource, lines: string[], idx = index()) => {
  const sheet = readSheetWithSpec(
    TXN_COLUMNS[resource],
    Buffer.from(lines.join('\n')),
  );
  return planTxnRows(resource, sheet.rows, idx, sheet.columns);
};

const codes = (rows: ReturnType<typeof plan>) =>
  rows.map((r) => r.errors.map((e) => e.code));

describe('unapplied payments received', () => {
  const invoices = index({
    openDocs: [
      doc({ id: 900, number: 'INV-1', dueCents: 10000 }),
      doc({ id: 901, number: 'INV-2', dueCents: 5000 }),
    ],
  });
  const HEAD =
    'Payment no,Date,Customer,Deposit to,Invoice no,Amount,Total amount';

  it('keeps a total above the applied lines as customer credit', () => {
    const rows = plan(
      'payments-received',
      [HEAD, 'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,100.00,130.00'],
      invoices,
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc).toMatchObject({
      totalCents: 13000,
      unappliedCents: 3000,
      lines: [{ docId: 900, amountCents: 10000 }],
    });
    expect(rows[0].data).toMatchObject({
      totalCents: 13000,
      unappliedCents: 3000,
    });
    expect(rows[0].warnings).toEqual([
      '30.00 is not applied to an invoice; it is kept as credit for the customer.',
    ]);
  });

  it('takes a line without an invoice, or a payment with no invoice at all, as unapplied', () => {
    const rows = plan(
      'payments-received',
      [
        'Payment no,Date,Customer,Deposit to,Invoice no,Amount',
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-2,50.00',
        'P-1,2025-04-01,Lakeside Cafe,Checking,,25.00',
        'P-2,2025-04-02,Hilltop Bakery,Checking,,40.00',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([[], []]);
    expect(rows[0].doc).toMatchObject({
      totalCents: 7500,
      unappliedCents: 2500,
    });
    expect(rows[1].doc).toMatchObject({
      totalCents: 4000,
      unappliedCents: 4000,
    });
  });

  it('imports a file with no invoice column as credit, saying so on each payment', () => {
    const rows = plan('payments-received', [
      'Date,Customer,Deposit to,Amount',
      '2025-04-01,Lakeside Cafe,Checking,40.00',
    ]);
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].warnings[0]).toMatch(/40\.00 is not applied/);
  });

  it('refuses a total below the lines and a zero payment', () => {
    const rows = plan(
      'payments-received',
      [
        HEAD,
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,100.00,90.00',
        'P-2,2025-04-01,Lakeside Cafe,Checking,,,0.00',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([
      ['PAYMENT_TOTAL_TOO_SMALL'],
      ['TOTAL_NOT_POSITIVE'],
    ]);
  });

  it('still refuses an applied line above the open balance', () => {
    const rows = plan(
      'payments-received',
      [HEAD, 'P-1,2025-04-01,Lakeside Cafe,Checking,INV-2,60.00,200.00'],
      invoices,
    );
    expect(codes(rows)).toEqual([['PAYMENT_EXCEEDS_BALANCE']]);
  });

  it('refuses re-importing a payment applied in the app to an invoice the file does not name', () => {
    const idx = index({
      ...invoices,
      links: new Map([['P-1', 500]]),
      appliedByLinked: new Map([
        [
          500,
          new Map([
            [900, 10000],
            [901, 2000],
          ]),
        ],
      ]),
    });
    const rows = plan(
      'payments-received',
      [HEAD, 'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,100.00,130.00'],
      idx,
    );
    expect(codes(rows)).toEqual([['PAYMENT_APPLIED_SINCE_IMPORT']]);
    expect(rows[0].errors[0].message).toMatch(/invoice INV-2/);
  });
});

describe('bill payments with a prepayment', () => {
  it('keeps the excess as a prepayment to the vendor', () => {
    const rows = plan(
      'bill-payments',
      [
        'Check no,Date,Vendor,Payment account,Bill no,Amount,Total amount',
        'C-1,2025-05-01,Paper Supply Co,Checking,1001,80.00,100.00',
      ],
      index({
        openDocs: [
          doc({ id: 800, number: '1001', contactId: 60, dueCents: 8000 }),
        ],
      }),
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc).toMatchObject({
      totalCents: 10000,
      unappliedCents: 2000,
    });
    expect(rows[0].warnings).toEqual([
      '20.00 is not applied to a bill; it is kept as a prepayment to the vendor.',
    ]);
  });
});

describe('open balance check with linked payments (follow-up c)', () => {
  it('does not free what a linked payment applies when that payment is itself refused', () => {
    // INV-1 has 0 left; P-1 (linked) applies 50 today and the file raises it to 150 (refused: only 100 is
    // open with its own 50 counted). P-2 then must not get P-1's 50.
    const idx = index({
      openDocs: [doc({ id: 900, number: 'INV-1', dueCents: 5000 })],
      links: new Map([['P-1', 500]]),
      appliedByLinked: new Map([[500, new Map([[900, 5000]])]]),
    });
    const rows = plan(
      'payments-received',
      [
        'Payment no,Date,Customer,Deposit to,Invoice no,Amount',
        'P-1,2025-04-01,Lakeside Cafe,Checking,INV-1,150.00',
        'P-2,2025-04-02,Lakeside Cafe,Checking,INV-1,60.00',
      ],
      idx,
    );
    expect(codes(rows)).toEqual([
      ['PAYMENT_EXCEEDS_BALANCE'],
      ['PAYMENT_EXCEEDS_BALANCE'],
    ]);
    expect(rows[1].errors[0].message).toMatch(/than the 50\.00 still open/);
  });
});

describe('credit memos applied in the file', () => {
  const invoices = index({
    openDocs: [
      doc({ id: 900, number: 'INV-1', dueCents: 3000 }),
      doc({ id: 901, number: 'INV-2', dueCents: 5000 }),
      doc({ id: 902, number: 'INV-3', contactId: 51 }),
      doc({ id: 903, number: 'INV-4', payable: false }),
    ],
  });
  const HEAD =
    'Credit memo no,Customer,Date,Product/Service,Amount,Apply to invoice,Amount applied';

  it('applies to named invoices and leaves the rest open', () => {
    const rows = plan(
      'credit-memos',
      [
        HEAD,
        'CM-1,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-1,20.00',
        'CM-1,Lakeside Cafe,2025-02-03,,,INV-2,10.00',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc.lines).toHaveLength(1);
    expect(rows[0].doc).toMatchObject({
      totalCents: 4000,
      applications: [
        { docId: 900, amountCents: 2000, toApplyCents: 2000 },
        { docId: 901, amountCents: 1000, toApplyCents: 1000 },
      ],
    });
    expect(rows[0].data).toMatchObject({ appliedCents: 3000 });
  });

  it('keeps an application-only continuation row (it is not a subtotal)', () => {
    const rows = plan(
      'credit-memos',
      [
        HEAD,
        'CM-1,Lakeside Cafe,2025-02-03,Consulting,40.00,,',
        ',,,,,INV-1,20.00',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].rows).toEqual([2, 3]);
    expect(rows[0].doc.applications).toHaveLength(1);
  });

  it('checks the invoice, its customer, delivery and duplicates', () => {
    const rows = plan(
      'credit-memos',
      [
        HEAD,
        'CM-1,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-9,1.00',
        'CM-2,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-3,1.00',
        'CM-3,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-4,1.00',
        'CM-4,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-2,1.00',
        'CM-4,Lakeside Cafe,2025-02-03,,,INV-2,1.00',
        'CM-5,Lakeside Cafe,2025-02-03,Consulting,40.00,,1.00',
        'CM-6,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-2,0',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([
      ['INVOICE_NOT_FOUND'],
      ['INVOICE_CUSTOMER_MISMATCH'],
      ['INVOICE_NOT_DELIVERED'],
      ['DUPLICATE_APPLICATION'],
      ['INVOICE_REQUIRED'],
      ['AMOUNT_INVALID'],
    ]);
  });

  it('never applies more than the credit total or the invoice balance, across the file', () => {
    const rows = plan(
      'credit-memos',
      [
        HEAD,
        'CM-1,Lakeside Cafe,2025-02-03,Consulting,10.00,INV-2,10.01',
        'CM-2,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-1,30.00',
        'CM-3,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-1,0.01',
      ],
      invoices,
    );
    expect(codes(rows)).toEqual([
      ['CREDIT_EXCEEDS_TOTAL'],
      [],
      ['CREDIT_EXCEEDS_BALANCE'],
    ]);
  });

  it('on re-import leaves an equal application alone and refuses a changed one', () => {
    const idx = index({
      ...invoices,
      links: new Map([
        ['CM-1', 700],
        ['CM-2', 701],
      ]),
      // The invoices' due already reflects these applications.
      appliedByLinked: new Map([
        [700, new Map([[900, 2000]])],
        [701, new Map([[901, 1000]])],
      ]),
    });
    const rows = plan(
      'credit-memos',
      [
        HEAD,
        'CM-1,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-1,20.00',
        'CM-2,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-2,15.00',
      ],
      idx,
    );
    expect(codes(rows)).toEqual([[], ['CREDIT_APPLICATION_CHANGED']]);
    expect(rows[0].doc.applications[0].toApplyCents).toBe(0);
  });

  it('counts what a linked credit applies to documents the file does not name', () => {
    const idx = index({
      ...invoices,
      links: new Map([['CM-1', 700]]),
      appliedByLinked: new Map([[700, new Map([[901, 3500]])]]),
    });
    const rows = plan(
      'credit-memos',
      [HEAD, 'CM-1,Lakeside Cafe,2025-02-03,Consulting,40.00,INV-1,10.00'],
      idx,
    );
    expect(codes(rows)).toEqual([['CREDIT_EXCEEDS_TOTAL']]);
  });
});

describe('vendor credits applied to bills', () => {
  it('applies to the vendor bill by number', () => {
    const rows = plan(
      'vendor-credits',
      [
        'Vendor credit no,Vendor,Date,Product/Service,Qty,Rate,Apply to bill,Amount applied',
        'VC-1,Paper Supply Co,2025-06-01,Paper,2,6.00,1001,12.00',
        'VC-2,Paper Supply Co,2025-06-01,Paper,1,6.00,D-1,1.00',
      ],
      index({
        openDocs: [
          doc({ id: 800, number: '1001', contactId: 60, dueCents: 5000 }),
          doc({ id: 802, number: 'D-1', contactId: 60, payable: false }),
        ],
      }),
    );
    expect(codes(rows)).toEqual([[], ['BILL_NOT_OPEN']]);
    expect(rows[0].doc.applications).toEqual([
      { row: 2, docId: 800, amountCents: 1200, toApplyCents: 1200 },
    ]);
  });
});

describe('transaction discounts', () => {
  const HEAD =
    'Sales receipt no,Customer,Date,Deposit to,Product/Service,Qty,Rate,Discount';

  it('imports an amount discount on the document and nets the total', () => {
    const rows = plan('sales-receipts', [
      HEAD,
      'SR-1,Lakeside Cafe,2025-02-02,Checking,Consulting,2,25.00,5.00',
      'SR-1,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,5.00',
    ]);
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc).toMatchObject({ discountCents: 500, totalCents: 5500 });
    // Slice 4 (c): a bare number under a plain "Discount" header is an amount, with a warning.
    expect(rows[0].warnings).toEqual([
      'Discount 5.00 is read as an amount; write 5.00% or name the column "Discount %" for a percentage.',
    ]);
  });

  it('converts a percentage to cents, exactly or rounded half up with a warning', () => {
    const rows = plan('credit-memos', [
      'Credit memo no,Customer,Date,Product/Service,Amount,Discount %',
      'CM-1,Lakeside Cafe,2025-02-03,Consulting,40.00,10',
      'CM-2,Lakeside Cafe,2025-02-03,Consulting,33.35,10',
    ]);
    expect(codes(rows)).toEqual([[], []]);
    expect(rows[0].doc).toMatchObject({ discountCents: 400, totalCents: 3600 });
    expect(rows[0].warnings).toEqual([]);
    // 10% of 33.35 = 3.335 -> 3.34.
    expect(rows[1].doc).toMatchObject({ discountCents: 334, totalCents: 3001 });
    expect(rows[1].warnings).toEqual([
      'Discount 10 of 33.35 is imported as the amount 3.34 (rounded to the cent; the document shows an amount, not a percentage).',
    ]);
  });

  it('reads "5%" in a plain Discount column as a percentage', () => {
    const rows = plan('estimates', [
      'Estimate no,Customer,Date,Product/Service,Amount,Discount',
      'E-1,Lakeside Cafe,2025-02-01,Consulting,80.00,5%',
    ]);
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc).toMatchObject({ discountCents: 400, totalCents: 7600 });
  });

  it('refuses discounts it cannot represent', () => {
    const rows = plan(
      'sales-receipts',
      [
        HEAD + ',Tax code',
        'SR-1,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,abc,',
        'SR-2,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,-1.00,',
        'SR-3,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,101%,',
        'SR-4,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,10.01,',
        'SR-5,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,10.00,',
        'SR-6,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,1.00,CA',
        'SR-7,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,1.00,',
        'SR-7,Lakeside Cafe,2025-02-02,Checking,Consulting,1,10.00,2.00,',
      ],
      index({
        salesTaxEnabled: true,
        taxRates: [{ id: 5, code: 'CA', name: 'California', active: true }],
      }),
    );
    expect(codes(rows)).toEqual([
      ['DISCOUNT_INVALID'],
      ['DISCOUNT_INVALID'],
      ['DISCOUNT_INVALID'],
      ['DISCOUNT_EXCEEDS_SUBTOTAL'],
      ['TOTAL_NOT_POSITIVE'],
      ['DISCOUNT_WITH_TAX'],
      ['HEADER_CONFLICT'],
    ]);
  });

  it('imports a vendor credit discount since slice 4', () => {
    const rows = plan('vendor-credits', [
      'Vendor credit no,Vendor,Date,Product/Service,Amount,Discount amount',
      'VC-1,Paper Supply Co,2025-06-01,Paper,10.00,1.00',
    ]);
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc).toMatchObject({ discountCents: 100, totalCents: 900 });
    expect(rows[0].warnings).toEqual([]);
  });
});

describe('journal auto-number reservation (follow-ups a and b)', () => {
  const JE = 'Journal no,Date,Account,Debit,Credit';

  it('shows the number each new journal will get and refuses a later explicit collision', () => {
    const rows = plan(
      'journal-entries',
      [
        JE,
        ',2025-01-15,Office Supplies,10.00,',
        ',2025-01-15,Checking,,10.00',
        'JE-9,2025-01-16,Office Supplies,5.00,',
        'JE-9,2025-01-16,Checking,,5.00',
        ',2025-01-17,Office Supplies,7.00,',
        ',2025-01-17,Checking,,7.00',
        'JE-0012,2025-01-18,Office Supplies,1.00,',
        'JE-0012,2025-01-18,Checking,,1.00',
      ],
      index({ journalAutoNumber: true, journalNextNumber: 'JE-0010' }),
    );
    // JE-0010 to the first, the engine advances for JE-9 too (JE-0011), JE-0012 to the third.
    expect(rows.map((r) => r.data.number)).toEqual([
      'JE-0010',
      'JE-9',
      'JE-0012',
      'JE-0012',
    ]);
    expect(codes(rows)).toEqual([[], [], [], ['DOCUMENT_NUMBER_EXISTS']]);
    expect(rows[3].errors[0].message).toMatch(/row 6/);
    expect(rows[0].doc.number).toBeUndefined();
  });

  it('uses the IMP- number when the next one is taken, and refuses a taken IMP- number', () => {
    const lines = [
      JE,
      ',2025-01-15,Office Supplies,10.00,',
      ',2025-01-15,Checking,,10.00',
    ];
    const first = plan(
      'journal-entries',
      lines,
      index({
        journalAutoNumber: true,
        journalNextNumber: '7',
        documentNumbers: new Map([['7', 1]]),
      }),
    );
    expect(codes(first)).toEqual([[]]);
    const imp = importJournalNumber(first[0].key);
    expect(first[0].data.number).toBe(imp);
    const taken = plan(
      'journal-entries',
      lines,
      index({
        journalAutoNumber: true,
        journalNextNumber: '7',
        documentNumbers: new Map([
          ['7', 1],
          [imp.toLowerCase(), 2],
        ]),
      }),
    );
    expect(codes(taken)).toEqual([['DOCUMENT_NUMBER_EXISTS']]);
  });

  it('does not reserve for a journal already imported (an edit keeps its number)', () => {
    const lines = [
      JE,
      'JE-1,2025-01-15,Office Supplies,10.00,',
      'JE-1,2025-01-15,Checking,,10.00',
    ];
    const rows = plan(
      'journal-entries',
      lines,
      index({
        journalAutoNumber: true,
        journalNextNumber: 'JE-1',
        links: new Map([['JE-1', 3]]),
      }),
    );
    expect(codes(rows)).toEqual([[]]);
  });
});
