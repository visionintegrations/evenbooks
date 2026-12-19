import {
  commitOrder,
  documentNumberKey,
  MigrationIndex,
  planQboRows,
} from './QboPlanner';

const index = (over: Partial<MigrationIndex> = {}): MigrationIndex => ({
  baseCurrency: 'USD',
  links: new Map(),
  accounts: [
    {
      id: 1,
      name: 'Accounts Receivable (A/R)',
      fullName: 'Accounts Receivable (A/R)',
      accountType: 'accounts-receivable',
      slug: 'accounts-receivable',
      predefined: true,
    },
    {
      id: 2,
      name: 'Opening Balance Equity',
      fullName: 'Opening Balance Equity',
      accountType: 'equity',
      slug: 'opening-balance-equity',
      predefined: true,
    },
    {
      id: 3,
      name: 'Rent',
      fullName: 'Rent',
      accountType: 'expense',
      slug: 'rent',
      code: '6100',
    },
    { id: 4, name: 'Services', fullName: 'Services', accountType: 'income' },
    {
      id: 5,
      name: 'Inventory Asset',
      fullName: 'Inventory Asset',
      accountType: 'inventory',
      slug: 'inventory-asset',
    },
    {
      id: 6,
      name: 'Cost of Goods Sold',
      fullName: 'Cost of Goods Sold',
      accountType: 'cost-of-goods-sold',
      slug: 'cost-of-goods-sold',
    },
  ],
  contacts: [{ id: 50, displayName: 'Acme Events', fullName: 'Acme Events' }],
  contactLinks: new Map(),
  terms: [{ id: 9, name: 'Net 30' }],
  items: [],
  documentNumbers: new Map([['900', 77]]),
  ...over,
});

const rows = (list: Array<Record<string, string>>) =>
  list.map((cells, i) => ({ row: i + 2, cells }));

describe('planQboRows: accounts', () => {
  it('creates new accounts, matches system ones and resolves file parents', () => {
    const plan = planQboRows(
      'accounts',
      rows([
        {
          name: 'Vehicles:Truck',
          type: 'Fixed Assets',
          detailType: 'Vehicles',
        },
        { name: 'Vehicles', type: 'Fixed Assets', detailType: 'Vehicles' },
        { name: 'A/R', type: 'Accounts receivable (A/R)' },
        {
          name: 'Opening Balance Equity',
          type: 'Equity',
          detailType: 'Opening Balance Equity',
        },
        { name: 'Rent', type: 'Expenses' },
      ]),
      index(),
    );
    expect(
      plan.map((r) => [r.action, r.entityId, r.errors.map((e) => e.code)]),
    ).toEqual([
      ['create', undefined, []],
      ['create', undefined, []],
      ['match', 1, []],
      ['match', 2, []],
      ['match', 3, []],
    ]);
    expect(plan[0].refs.parent).toEqual({ key: 'Vehicles' });
    expect(plan[2].linkOnly).toBe(true);
    expect(commitOrder(plan).map((r) => r.key)[0]).toBe('Vehicles');
  });

  it('updates linked accounts and rejects conflicts', () => {
    const plan = planQboRows(
      'accounts',
      rows([
        { name: 'Office Rent', type: 'Expenses', code: '6100' },
        { name: 'Rent', type: 'Income' },
        { name: 'Ghost:Child', type: 'Expenses' },
        { name: 'Rent:Storage', type: 'Income' },
        { name: 'Linked', type: 'Expenses' },
        { name: 'Services:Archive', type: 'Expenses' },
      ]),
      index({ links: new Map([['Linked', 3]]) }),
    );
    expect(plan.map((r) => r.errors.map((e) => e.code))).toEqual([
      ['ACCOUNT_CODE_EXISTS'],
      ['ACCOUNT_TYPE_CONFLICT'],
      ['PARENT_NOT_FOUND'],
      ['PARENT_INVALID'],
      [],
      ['PARENT_TYPE_MISMATCH'],
    ]);
    expect(plan[4]).toMatchObject({ action: 'update', entityId: 3 });
    expect(plan[0].action).toBeNull();
  });
});

describe('planQboRows: customers', () => {
  it('resolves parents, terms and duplicates', () => {
    const plan = planQboRows(
      'customers',
      rows([
        { name: 'Acme Events:Spring Gala', terms: 'Net 30' },
        { name: 'Blue Door Studio', terms: 'Net 45' },
        { name: 'Blue Door Studio:Launch', terms: '2% 10 Net 30' },
        { name: 'blue door studio' },
        { name: 'Nobody:Child' },
        { name: 'Euro Client', currency: 'EUR' },
      ]),
      index(),
    );
    expect(plan.map((r) => r.errors.map((e) => e.code))).toEqual([
      [],
      [],
      ['TERMS_NOT_FOUND'],
      ['DUPLICATE_ROW'],
      ['PARENT_NOT_FOUND'],
      ['CURRENCY_NOT_SUPPORTED'],
    ]);
    expect(plan[0].refs).toEqual({ parent: { id: 50 }, term: { id: 9 } });
    expect(plan[1].createTerm).toEqual({ name: 'Net 45', dueDays: 45 });
    expect(plan[0].action).toBe('create');
  });
});

describe('planQboRows: items', () => {
  it('resolves accounts and inventory defaults', () => {
    const plan = planQboRows(
      'items',
      rows([
        {
          name: 'Consulting',
          type: 'Service',
          price: '150',
          incomeAccount: 'Services',
        },
        {
          name: 'Widget',
          type: 'Inventory',
          price: '10',
          incomeAccount: 'Services',
          cost: '4',
        },
        { name: 'Bad', type: 'Service', price: '1', incomeAccount: 'Rent' },
        { name: 'Missing', type: 'Service', price: '1', incomeAccount: 'Nope' },
      ]),
      index(),
    );
    expect(plan.map((r) => r.errors.map((e) => e.code))).toEqual([
      [],
      [],
      ['ACCOUNT_TYPE_INVALID'],
      ['ACCOUNT_NOT_FOUND'],
    ]);
    expect(plan[1].refs).toEqual({
      incomeAccount: { id: 4 },
      expenseAccount: { id: 6 },
      inventoryAccount: { id: 5 },
    });
  });
});

describe('planQboRows: open items', () => {
  it('resolves customers and refuses taken invoice numbers', () => {
    const plan = planQboRows(
      'invoices',
      rows([
        {
          num: '1001',
          customer: 'Acme Events',
          date: '2025-12-01',
          openBalance: '100',
          terms: 'Net 30',
        },
        {
          num: '900',
          customer: 'Acme Events',
          date: '2025-12-01',
          openBalance: '100',
        },
        {
          num: '1002',
          customer: 'Unknown Co',
          date: '2025-12-01',
          openBalance: '100',
        },
        {
          num: '1001',
          customer: 'Acme Events',
          date: '2025-12-02',
          openBalance: '5',
        },
      ]),
      index(),
    );
    expect(plan.map((r) => r.errors.map((e) => e.code))).toEqual([
      [],
      ['INVOICE_NUMBER_EXISTS'],
      ['CUSTOMER_NOT_FOUND'],
      ['DUPLICATE_ROW'],
    ]);
    expect(plan[0].refs).toEqual({ contact: { id: 50 }, term: { id: 9 } });
  });

  it('lets two vendors use one bill number, but not one vendor twice', () => {
    const bill = (num: string, vendor: string, date: string) => ({
      num,
      vendor,
      date,
      openBalance: '100',
    });
    const plan = planQboRows(
      'bills',
      rows([
        bill('7', 'Vendor A', '2025-12-01'),
        bill('7', 'Vendor B', '2025-12-01'),
        bill('7', 'Vendor A', '2025-12-02'),
        bill('900', 'Vendor A', '2025-12-01'),
        bill('900', 'Vendor B', '2025-12-01'),
      ]),
      index({
        contacts: [
          { id: 60, fullName: 'Vendor A' },
          { id: 61, fullName: 'Vendor B' },
        ] as any,
        documentNumbers: new Map([[documentNumberKey('900', 60), 77]]),
      }),
    );
    expect(plan.map((r) => r.errors.map((e) => e.code))).toEqual([
      [],
      [],
      ['DUPLICATE_NUMBER'],
      ['BILL_NUMBER_EXISTS'],
      [],
    ]);
  });

  it('updates an invoice already linked to the same number', () => {
    const plan = planQboRows(
      'invoices',
      rows([
        {
          num: '900',
          customer: 'Acme Events',
          date: '2025-12-01',
          openBalance: '100',
        },
      ]),
      index({ links: new Map([['900', 77]]) }),
    );
    expect(plan[0]).toMatchObject({
      action: 'update',
      entityId: 77,
      errors: [],
    });
  });

  it('generates bill numbers when Num is blank', () => {
    const plan = planQboRows(
      'bills',
      rows([
        {
          num: '',
          vendor: 'Acme Events',
          date: '2025-12-10',
          openBalance: '45.00',
        },
      ]),
      index(),
    );
    expect(plan[0].errors).toEqual([]);
    expect(plan[0].data.number).toBe('QB-20251210-4500');
  });
});

describe('fixture CSVs (scripts/evenbooks/fixtures/qbo)', () => {
  const fs = require('fs');

  const path = require('path');
  const { readQboSheet } = require('./QboSheet');
  const dir = path.resolve(
    __dirname,
    '../../../../../../../scripts/evenbooks/fixtures/qbo',
  );
  const load = (resource: any, file: string) =>
    readQboSheet(resource, fs.readFileSync(path.join(dir, file)));

  it.each([
    ['accounts', 'accounts.csv', 15],
    ['customers', 'customers.csv', 4],
    ['vendors', 'vendors.csv', 2],
    ['items', 'items.csv', 3],
    ['invoices', 'open_invoices.csv', 2],
    ['bills', 'unpaid_bills.csv', 1],
  ])('%s parses cleanly', (resource, file, count) => {
    const sheet = load(resource, file);
    expect(sheet.missing).toEqual([]);
    expect(sheet.rows).toHaveLength(count);
    const plan = planQboRows(
      resource as any,
      sheet.rows,
      index({
        contacts: [
          {
            id: 50,
            displayName: 'Harbor Light Cafe',
            fullName: 'Harbor Light Cafe',
          },
          {
            id: 51,
            displayName: 'Spring Launch',
            fullName: 'Maple Row Studio:Spring Launch',
          },
          {
            id: 52,
            displayName: 'Paper Trail Supply',
            fullName: 'Paper Trail Supply',
          },
        ],
        accounts: [
          ...index().accounts,
          {
            id: 20,
            name: 'Consulting Income',
            fullName: 'Consulting Income',
            accountType: 'income',
          },
          {
            id: 21,
            name: 'Merchandise Sales',
            fullName: 'Merchandise Sales',
            accountType: 'income',
          },
          {
            id: 22,
            name: 'Contract Labor',
            fullName: 'Contract Labor',
            accountType: 'cost-of-goods-sold',
          },
        ],
        documentNumbers: new Map(),
      }),
      { conversionDate: '2025-12-31' },
    );
    expect(plan.flatMap((r) => r.errors)).toEqual([]);
  });

  it('open invoices total 1,500.00 and the unpaid bill 450.00', () => {
    const sum = (rows: any[]) =>
      rows.reduce(
        (s, r) => s + Number(String(r.cells.openBalance).replace(/[$,]/g, '')),
        0,
      );
    expect(sum(load('invoices', 'open_invoices.csv').rows)).toBe(1500);
    expect(sum(load('bills', 'unpaid_bills.csv').rows)).toBe(450);
  });
});
