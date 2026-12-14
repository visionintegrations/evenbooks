import { buildCatalogue } from './catalogue';
import { BUILDER_LIMITS, Source, validateSpec } from './spec';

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
    id: 5,
    name: 'Region',
    dataType: 'text',
    options: null,
    active: true,
    entityTypes: ['Customer'],
  },
  {
    id: 6,
    name: 'Old',
    dataType: 'text',
    options: null,
    active: false,
    entityTypes: ['Bill'],
  },
];
const cat = (s: Source) => buildCatalogue(s, custom);
const check = (raw: unknown) => validateSpec(raw, cat);
const base = { source: 'transactions', columns: ['date', 'account', 'amount'] };

describe('M7.4d builder spec validator', () => {
  it('accepts and normalises a minimal spec', () => {
    expect(check(base)).toEqual({
      spec: {
        ...base,
        filters: [],
        groupBy: [],
        sort: [],
        pivot: null,
        detail: true,
      },
    });
  });

  it('appends active custom fields of the source only', () => {
    expect(cat('transactions').has('cf_4')).toBe(true);
    expect(cat('transactions').has('cf_5')).toBe(false);
    expect(cat('transactions').has('cf_6')).toBe(false);
    expect(cat('customers').has('cf_5')).toBe(true);
  });

  it.each([
    [
      { ...base, columns: ['amount; DROP TABLE accounts'] },
      'REPORT_FIELD_UNKNOWN',
    ],
    [{ ...base, columns: ['cf_5'] }, 'REPORT_FIELD_UNKNOWN'],
    [
      {
        ...base,
        filters: [{ field: 'memo', op: "= '' OR 1=1 --", value: 'x' }],
      },
      'REPORT_SPEC_INVALID',
    ],
    [
      { ...base, filters: [{ field: 'memo', op: 'in', value: ['x'] }] },
      'REPORT_SPEC_INVALID',
    ],
    [
      { ...base, filters: [{ field: 'debit', op: 'gte', value: '1e9' }] },
      'REPORT_SPEC_INVALID',
    ],
    [
      {
        ...base,
        filters: [{ field: 'date', op: 'between', value: ['2026-01-01'] }],
      },
      'REPORT_SPEC_INVALID',
    ],
    [
      { ...base, filters: [{ field: 'cf_4', op: 'eq', value: 'East' }] },
      'REPORT_SPEC_INVALID',
    ],
    [
      { ...base, filters: [{ field: 'account', op: 'in', value: [0] }] },
      'REPORT_SPEC_INVALID',
    ],
    [{ ...base, sql: 'select 1' }, 'REPORT_SPEC_INVALID'],
    [{ ...base, source: 'users' }, 'REPORT_SPEC_INVALID'],
    [
      { ...base, groupBy: ['account', 'contact', 'class'] },
      'REPORT_SPEC_INVALID',
    ],
    [{ ...base, groupBy: ['amount'] }, 'REPORT_SPEC_INVALID'],
    [{ ...base, columns: [] }, 'REPORT_SPEC_INVALID'],
    [
      { ...base, sort: [{ field: 'date', direction: 'sideways' }] },
      'REPORT_SPEC_INVALID',
    ],
    [
      { ...base, dateRange: { from: '2026-02-01', to: '2026-01-01' } },
      'REPORT_SPEC_INVALID',
    ],
    [
      {
        ...base,
        pivot: {
          rowField: 'account',
          columnField: 'account',
          aggregate: 'count',
        },
      },
      'REPORT_SPEC_INVALID',
    ],
    [
      {
        ...base,
        pivot: {
          rowField: 'account',
          columnField: 'month',
          measure: 'memo',
          aggregate: 'sum',
        },
      },
      'REPORT_SPEC_INVALID',
    ],
    [
      {
        ...base,
        groupBy: ['account'],
        pivot: {
          rowField: 'account',
          columnField: 'month',
          aggregate: 'count',
        },
      },
      'REPORT_SPEC_INVALID',
    ],
  ])('refuses %j with %s', (raw, error) => {
    expect(check(raw)).toMatchObject({ error });
  });

  it('caps list sizes', () => {
    const ids = Array.from(
      { length: BUILDER_LIMITS.MAX_LIST_VALUES + 1 },
      (_, i) => i + 1,
    );
    expect(
      check({ ...base, filters: [{ field: 'account', op: 'in', value: ids }] }),
    ).toMatchObject({
      error: 'REPORT_SPEC_INVALID',
    });
  });

  it('keeps typed filter values, a pivot and the date range', () => {
    const res = check({
      ...base,
      columns: [],
      filters: [
        { field: 'account_type', op: 'in', value: ['income', 'expense'] },
        { field: 'cf_4', op: 'not_empty' },
        { field: 'debit', op: 'between', value: [1, '2.50'] },
      ],
      pivot: {
        rowField: 'account',
        columnField: 'cf_4',
        measure: 'amount',
        aggregate: 'sum',
      },
      dateRange: { preset: 'this_year', from: '2026-01-01', to: '2026-12-31' },
      basis: 'cash',
    });
    expect(res).toMatchObject({
      spec: {
        filters: [
          { field: 'account_type', op: 'in', value: ['income', 'expense'] },
          { field: 'cf_4', op: 'not_empty' },
          { field: 'debit', op: 'between', value: ['1', '2.50'] },
        ],
        pivot: {
          rowField: 'account',
          columnField: 'cf_4',
          measure: 'amount',
          aggregate: 'sum',
        },
        dateRange: {
          preset: 'this_year',
          from: '2026-01-01',
          to: '2026-12-31',
        },
        basis: 'cash',
      },
    });
  });
});
