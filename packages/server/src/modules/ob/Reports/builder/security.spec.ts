import knex from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { Ability } from '@casl/ability';
import { buildReport, toTableData } from './aggregate';
import { buildCatalogue, readableEntityTypes } from './catalogue';
import { compileTransactionFilters } from './compile';
import { validateSpec } from './spec';

// Evenbooks M7.4d security review: custom field values follow the record's View ability,
// and spreadsheet exports never start a text cell with a formula character.

const custom = [
  {
    id: 4,
    name: 'Crew',
    dataType: 'dropdown',
    options: ['North'],
    active: true,
    entityTypes: ['SaleInvoice'],
  },
  {
    id: 7,
    name: 'Job',
    dataType: 'text',
    options: null,
    active: true,
    entityTypes: ['Bill', 'SaleInvoice'],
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
const billsOnly = new Ability([{ action: 'View', subject: 'Bill' }] as any);

describe('M7.4d custom field abilities', () => {
  it('lists only the entity types the caller can read', () => {
    expect(readableEntityTypes('transactions', billsOnly)).toEqual(['Bill']);
    expect(readableEntityTypes('customers', billsOnly)).toEqual([]);
    expect(readableEntityTypes('transactions', undefined)).toEqual([]);
  });

  it('drops custom fields on unreadable records, so a spec using one is refused', () => {
    const cat = buildCatalogue(
      'transactions',
      custom,
      readableEntityTypes('transactions', billsOnly),
    );
    expect(cat.has('cf_4')).toBe(false);
    expect(cat.has('cf_7')).toBe(true);
    expect(buildCatalogue('customers', custom, []).has('cf_5')).toBe(false);
    const res = validateSpec(
      { source: 'transactions', columns: ['cf_4'] },
      (s) => buildCatalogue(s, custom, readableEntityTypes(s, billsOnly)),
    );
    expect(res).toMatchObject({ error: 'REPORT_FIELD_UNKNOWN' });
  });

  it('custom field filters match values on readable record types only', () => {
    const db = knex({
      client: 'mysql2',
      ...knexSnakeCaseMappers({ upperCase: true }),
    });
    const cat = buildCatalogue('transactions', custom, ['Bill']);
    const compiled = compileTransactionFilters(
      [{ field: 'cf_7', op: 'eq', value: 'J1' }],
      cat,
      {
        accounts: new Map(),
        classCategoryId: null,
        locationCategoryId: null,
        customEntityTypes: ['Bill'],
      },
    );
    const qb = db('accounts_transactions');
    compiled.apply(qb);
    const { sql, bindings } = qb.toSQL();
    expect(sql).toContain('`CFV`.`ENTITY_TYPE` in (?)');
    expect(bindings).toEqual([7, 'Bill', 'J1']);
  });
});

describe('M7.4d export formula injection', () => {
  it('prefixes formula-like text with a quote and keeps numbers numeric', () => {
    const cat = buildCatalogue('transactions', []);
    const spec: any = {
      source: 'transactions',
      columns: ['memo', 'amount'],
      filters: [],
      groupBy: [],
      sort: [],
      pivot: null,
      detail: true,
    };
    const report = buildReport(
      ['=HYPERLINK("x")', '+1', '-2', '@SUM(A1)', '\tTab', '\rCR', 'Plain'].map(
        (memo, i) => ({
          values: { memo, amount: BigInt(-(i + 1) * 1000) },
        }),
      ),
      { title: 'T', spec, catalogue: cat },
    );
    const t = toTableData(report);
    expect(t.rows.slice(0, 7).map((r) => r.cells[0].value)).toEqual([
      `'=HYPERLINK("x")`,
      "'+1",
      "'-2",
      "'@SUM(A1)",
      "'\tTab",
      "'\rCR",
      'Plain',
    ]);
    expect(t.rows[0].cells[1].value).toBe(-1);
    expect(t.rows.at(-1)!.cells[1].value).toBe(-28);
  });
});
