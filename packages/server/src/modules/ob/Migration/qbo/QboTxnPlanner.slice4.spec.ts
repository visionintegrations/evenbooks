import { readSheetWithSpec } from './QboSheet';
import { TXN_COLUMNS, TxnResource } from './QboTxnColumns';
import { OpenDoc, TxnIndex, planTxnRows } from './QboTxnPlanner';

/** Evenbooks G38 slice 4 (design m8-g38-import.md, "Slice 4"). Fixture names are invented. */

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
    acct(4, 'Euro Bank', 'bank'),
  ],
  customers: [
    { id: 50, displayName: 'Lakeside Cafe', fullName: 'Lakeside Cafe' },
    { id: 52, displayName: 'Rhine Traders', fullName: 'Rhine Traders' },
  ],
  vendors: [
    { id: 60, displayName: 'Paper Supply Co', fullName: 'Paper Supply Co' },
    { id: 62, displayName: 'Delft Parts', fullName: 'Delft Parts' },
  ],
  items: [
    { id: 70, name: 'Consulting', sellable: true, purchasable: false },
    { id: 72, name: 'Paper', sellable: false, purchasable: true },
  ],
  documentNumbers: new Map(),
  openingBalanceDate: null,
  baseCurrency: 'USD',
  contactCurrencies: new Map([
    [50, 'USD'],
    [52, 'EUR'],
    [62, 'EUR'],
  ]),
  accountCurrencies: new Map([[4, 'EUR']]),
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

describe('foreign-currency payments (planner)', () => {
  const HEAD =
    'Payment no,Date,Customer,Deposit to,Invoice no,Amount,Currency,Exchange rate';
  const idx = () =>
    index({
      openDocs: [
        doc({ id: 900, number: 'INV-E1', contactId: 52 }),
        doc({ id: 901, number: 'INV-1', contactId: 50 }),
      ],
    });

  it("takes the contact's currency and keeps the file's rate for the FX check", () => {
    const rows = plan(
      'payments-received',
      [HEAD, 'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,EUR,1.20'],
      idx(),
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc).toMatchObject({
      currencyCode: 'EUR',
      fileExchangeRate: '1.20',
    });
    expect(rows[0].data).toMatchObject({ currencyCode: 'EUR' });
  });

  it('refuses a Currency that is not the contact currency, with details', () => {
    const rows = plan(
      'payments-received',
      [HEAD, 'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,100.00,GBP,'],
      idx(),
    );
    expect(codes(rows)).toEqual([['CURRENCY_MISMATCH']]);
    expect(rows[0].errors[0].details).toEqual({
      field: 'currency_code',
      currency_code: 'GBP',
      allowed: ['EUR'],
    });
  });

  it('refuses a rate that is not a positive number (0 would otherwise mean "look it up")', () => {
    const rows = plan(
      'payments-received',
      [
        HEAD,
        'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,10.00,,0',
        'P-2,2030-01-20,Rhine Traders,Checking,INV-E1,10.00,,abc',
      ],
      idx(),
    );
    expect(codes(rows)).toEqual([
      ['INVALID_EXCHANGE_RATE'],
      ['INVALID_EXCHANGE_RATE'],
    ]);
  });

  it('ignores a rate on a home-currency payment with a warning', () => {
    const rows = plan(
      'payments-received',
      [HEAD, 'P-1,2030-01-20,Lakeside Cafe,Checking,INV-1,10.00,USD,1.30'],
      idx(),
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc.fileExchangeRate).toBeUndefined();
    expect(rows[0].warnings).toEqual([
      'Exchange rate 1.30 is ignored: this payment is in the home currency (USD).',
    ]);
  });

  it('warns that a home amount column is not read (bill payments)', () => {
    const rows = plan(
      'bill-payments',
      [
        'Check no,Date,Vendor,Payment account,Amount,Home amount',
        'C-1,2030-02-15,Delft Parts,Checking,50.00,55.00',
      ],
      idx(),
    );
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].doc.currencyCode).toBe('EUR');
    expect(rows[0].warnings.join(' ')).toMatch(/home currency amount column/);
  });

  it('flags conflicting rates on lines of one payment', () => {
    const rows = plan(
      'payments-received',
      [
        HEAD,
        'P-1,2030-01-20,Rhine Traders,Checking,INV-E1,10.00,EUR,1.20',
        'P-1,2030-01-20,Rhine Traders,Checking,,5.00,EUR,1.25',
      ],
      idx(),
    );
    expect(codes(rows)).toEqual([['HEADER_CONFLICT']]);
  });
});

describe('foreign rows on other types are refused (CURRENCY_NOT_SUPPORTED)', () => {
  it('refuses a credit memo or vendor credit for a foreign contact', () => {
    expect(
      codes(
        plan('credit-memos', [
          'Credit memo no,Customer,Date,Product/Service,Amount',
          'CM-1,Rhine Traders,2030-01-05,Consulting,40.00',
          'CM-2,Lakeside Cafe,2030-01-05,Consulting,40.00',
        ]),
      ),
    ).toEqual([['CURRENCY_NOT_SUPPORTED'], []]);
    expect(
      codes(
        plan('vendor-credits', [
          'Vendor credit no,Vendor,Date,Product/Service,Amount',
          'VC-1,Delft Parts,2030-01-05,Paper,12.00',
        ]),
      ),
    ).toEqual([['CURRENCY_NOT_SUPPORTED']]);
  });

  it('refuses a journal line on a foreign account and a non-home Currency column', () => {
    const rows = plan('journal-entries', [
      'Journal no,Date,Account,Debits,Credits,Currency',
      'JE-1,2030-01-05,Euro Bank,10.00,,',
      'JE-1,,Sales,,10.00,',
      'JE-2,2030-01-05,Checking,10.00,,EUR',
      'JE-2,,Sales,,10.00,',
      'JE-3,2030-01-05,Checking,10.00,,USD',
      'JE-3,,Sales,,10.00,',
    ]);
    expect(codes(rows)).toEqual([
      ['CURRENCY_NOT_SUPPORTED'],
      ['CURRENCY_NOT_SUPPORTED'],
      [],
    ]);
    expect(rows[0].errors[0].message).toMatch(/Euro Bank \(EUR\)/);
  });

  it('refuses a sales receipt deposited to a foreign account', () => {
    const rows = plan('sales-receipts', [
      'Sales receipt no,Customer,Date,Deposit to,Product/Service,Amount',
      'SR-1,Lakeside Cafe,2030-01-05,Euro Bank,Consulting,10.00',
    ]);
    expect(codes(rows)).toEqual([['CURRENCY_NOT_SUPPORTED']]);
  });

  it('leaves expenses alone (their own guard)', () => {
    const rows = plan('expenses', [
      'Ref no,Date,Payment account,Payee,Expense account,Amount',
      'EX-1,2030-01-05,Euro Bank,Delft Parts,Office Supplies,10.00',
    ]);
    expect(codes(rows)).toEqual([[]]);
  });
});

describe('slice-3 follow-ups', () => {
  it('(c) warns only when the discount header gives no unit', () => {
    const rows = plan('estimates', [
      'Estimate no,Customer,Date,Product/Service,Amount,Discount amount',
      'E-1,Lakeside Cafe,2030-02-01,Consulting,80.00,5.00',
    ]);
    expect(codes(rows)).toEqual([[]]);
    expect(rows[0].warnings).toEqual([]);
    const pct = plan('estimates', [
      'Estimate no,Customer,Date,Product/Service,Amount,Discount %',
      'E-1,Lakeside Cafe,2030-02-01,Consulting,80.00,5',
    ]);
    expect(pct[0].doc).toMatchObject({ discountCents: 400 });
    expect(pct[0].warnings).toEqual([]);
  });

  it('(d) counts refunds of a re-imported credit against its total', () => {
    const idx = index({
      openDocs: [doc({ id: 900, number: 'INV-1', dueCents: 5000 })],
      links: new Map([['CM-1', 15]]),
      refundedByLinked: new Map([[15, 3000]]),
    });
    const rows = plan(
      'credit-memos',
      [
        'Credit memo no,Customer,Date,Product/Service,Amount,Apply to invoice,Amount applied',
        'CM-1,Lakeside Cafe,2030-01-05,Consulting,40.00,INV-1,20.00',
      ],
      idx,
    );
    expect(codes(rows)).toEqual([['CREDIT_EXCEEDS_TOTAL']]);
    expect(rows[0].errors[0].message).toBe(
      'The credit applies 20.00 and 30.00 was refunded from it, more than its total of 40.00.',
    );
    const fits = plan(
      'credit-memos',
      [
        'Credit memo no,Customer,Date,Product/Service,Amount,Apply to invoice,Amount applied',
        'CM-1,Lakeside Cafe,2030-01-05,Consulting,40.00,INV-1,10.00',
      ],
      idx,
    );
    expect(codes(fits)).toEqual([[]]);
  });

  it('(e) does not add PAYMENT_APPLIED_SINCE_IMPORT to a payment that already has errors', () => {
    const idx = index({
      openDocs: [doc({ id: 901, number: 'INV-1' })],
      links: new Map([['P-1', 16]]),
      appliedByLinked: new Map([[16, new Map([[901, 1000]])]]),
    });
    const rows = plan(
      'payments-received',
      [
        'Payment no,Date,Customer,Deposit to,Invoice no,Amount',
        'P-1,2030-01-20,Lakeside Cafe,Checking,INV-404,10.00',
      ],
      idx,
    );
    expect(codes(rows)).toEqual([['INVOICE_NOT_FOUND']]);
  });
});
