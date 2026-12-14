import knex from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { SOURCE_ENTITY_TYPES, buildCatalogue } from './catalogue';
import {
  compileListFilters,
  compileTransactionFilters,
  likePattern,
  matchesCodeFilter,
} from './compile';
import { validateSpec } from './spec';

const db = knex({
  client: 'mysql2',
  ...knexSnakeCaseMappers({ upperCase: true }),
});
const custom = [
  {
    id: 4,
    name: 'Crew',
    dataType: 'dropdown',
    options: ['North', 'South'],
    active: true,
    entityTypes: ['SaleInvoice'],
  },
  {
    id: 7,
    name: 'Head count',
    dataType: 'number',
    options: null,
    active: true,
    entityTypes: ['Bill'],
  },
  {
    id: 5,
    name: 'Region',
    dataType: 'text',
    options: null,
    active: true,
    entityTypes: ['Customer'],
  },
];
const accounts = new Map(
  [
    {
      id: 1,
      name: 'Sales',
      accountType: 'income',
      normal: 'credit',
      parentAccountId: null,
    },
    {
      id: 2,
      name: 'Sales - parts',
      accountType: 'income',
      normal: 'credit',
      parentAccountId: 1,
    },
    {
      id: 3,
      name: 'Rent',
      accountType: 'expense',
      normal: 'debit',
      parentAccountId: null,
    },
    {
      id: 4,
      name: 'Bank',
      accountType: 'bank',
      normal: 'debit',
      parentAccountId: null,
    },
  ].map((a) => [a.id, a]),
);

const specOf = (raw: any) => {
  const res = validateSpec(raw, (s) => buildCatalogue(s, custom));
  if ('error' in res) throw new Error(res.message);
  return res.spec;
};

describe('M7.4d builder compiler', () => {
  it('compiles transaction filters to parameterised SQL (snapshot)', () => {
    const spec = specOf({
      source: 'transactions',
      columns: ['date'],
      filters: [
        { field: 'account', op: 'in', value: [1] },
        { field: 'account_type', op: 'in', value: ['income'] },
        { field: 'transaction_type', op: 'in', value: ['SaleInvoice', 'Bill'] },
        { field: 'memo', op: 'contains', value: "50%_off' OR 1=1" },
        { field: 'debit', op: 'gte', value: '10' },
        { field: 'date', op: 'between', value: ['2026-01-01', '2026-03-31'] },
        { field: 'class', op: 'in', value: [9] },
        { field: 'location', op: 'is_empty' },
        { field: 'cf_4', op: 'eq', value: 'North' },
        { field: 'cf_7', op: 'is_empty' },
        { field: 'contact', op: 'in', value: [12] },
        { field: 'amount', op: 'gte', value: '5' },
      ],
    });
    const compiled = compileTransactionFilters(
      spec.filters,
      buildCatalogue('transactions', custom),
      {
        accounts: accounts as any,
        classCategoryId: 1,
        locationCategoryId: 2,
        customEntityTypes: SOURCE_ENTITY_TYPES.transactions,
      },
    );
    const qb = db('accounts_transactions').select('id');
    compiled.apply(qb);
    const native = qb.toSQL().toNative();
    expect(native).toMatchSnapshot();
    // Values are bindings, never inlined into the SQL text.
    expect(native.sql).not.toContain('OR 1=1');
    expect(native.bindings).toContain("%50\\%\\_off' OR 1=1%");
    // Contact and amount are computed per row: narrowed in SQL, matched exactly in code.
    expect(compiled.code.map((f) => f.field)).toEqual(['contact', 'amount']);
  });

  it('an account filter includes sub-accounts; disjoint filters match nothing', () => {
    const cat = buildCatalogue('transactions', custom);
    const one = compileTransactionFilters(
      specOf({
        source: 'transactions',
        columns: ['date'],
        filters: [{ field: 'account', op: 'in', value: [1] }],
      }).filters,
      cat,
      {
        accounts: accounts as any,
        classCategoryId: null,
        locationCategoryId: null,
      },
    );
    const q1 = db('accounts_transactions');
    one.apply(q1);
    expect(q1.toSQL().bindings).toEqual([1, 2]);
    const none = compileTransactionFilters(
      specOf({
        source: 'transactions',
        columns: ['date'],
        filters: [
          { field: 'account', op: 'in', value: [3] },
          { field: 'account_type', op: 'in', value: ['income'] },
          { field: 'class', op: 'in', value: [1] },
        ],
      }).filters,
      cat,
      {
        accounts: accounts as any,
        classCategoryId: null,
        locationCategoryId: null,
      },
    );
    const q2 = db('accounts_transactions');
    none.apply(q2);
    expect(q2.toSQL().sql).toBe(
      'select * from `ACCOUNTS_TRANSACTIONS` where 1 = 0 and 1 = 0',
    );
  });

  it('compiles list filters (snapshot)', () => {
    const spec = specOf({
      source: 'customers',
      columns: ['display_name'],
      filters: [
        { field: 'status', op: 'eq', value: 'active' },
        { field: 'balance', op: 'gte', value: '100' },
        { field: 'cf_5', op: 'contains', value: 'West' },
        { field: 'email', op: 'is_empty' },
      ],
    });
    const qb = db('contacts').select('id');
    compileListFilters(
      'customers',
      spec.filters,
      buildCatalogue('customers', custom),
    ).apply(qb);
    expect(qb.toSQL().toNative()).toMatchSnapshot();
  });

  it('escapes LIKE wildcards', () => {
    expect(likePattern('a%b_c\\')).toBe('%a\\%b\\_c\\\\%');
  });

  it('code filters compare money exactly and ids by id', () => {
    const cat = buildCatalogue('transactions', custom);
    const amount = cat.get('amount')!;
    expect(
      matchesCodeFilter(
        10_010n,
        { field: 'amount', op: 'gte', value: '10.01' },
        amount,
      ),
    ).toBe(true);
    expect(
      matchesCodeFilter(
        10_009n,
        { field: 'amount', op: 'gte', value: '10.01' },
        amount,
      ),
    ).toBe(false);
    expect(
      matchesCodeFilter(
        5_000n,
        { field: 'amount', op: 'between', value: ['1', '5'] },
        amount,
      ),
    ).toBe(true);
    const contact = cat.get('contact')!;
    expect(
      matchesCodeFilter(
        'Acme',
        { field: 'contact', op: 'in', value: [3] },
        contact,
        3,
      ),
    ).toBe(true);
    expect(
      matchesCodeFilter(
        'Acme',
        { field: 'contact', op: 'in', value: [3] },
        contact,
        4,
      ),
    ).toBe(false);
    expect(
      matchesCodeFilter(
        null,
        { field: 'contact', op: 'is_empty' },
        contact,
        null,
      ),
    ).toBe(true);
    const num = cat.get('num')!;
    expect(
      matchesCodeFilter(
        'INV-7',
        { field: 'num', op: 'contains', value: 'inv' },
        num,
      ),
    ).toBe(true);
  });
});
