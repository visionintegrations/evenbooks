import knex from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import {
  commonTrackingCategories,
  documentDimensionCondition,
  findPerTransactionViolation,
  isReportRequestUrl,
  ledgerRowDimensionCondition,
  lineTrackingCategories,
  mergeDimensionColumns,
  parseReportDimensionFilter,
  resolveDimensionFilter,
} from './dimensions.utils';

// Same identifier mapping as the tenant knex (camelCase -> UPPER_SNAKE).
const db = knex({
  client: 'mysql2',
  ...knexSnakeCaseMappers({ upperCase: true }),
});

afterAll(() => db.destroy());

const CLASS = 1;
const LOCATION = 2;
const tags = (...pairs: Array<[number, number]>) =>
  pairs.map(([categoryId, optionId]) => ({ categoryId, optionId }));

describe('lineTrackingCategories', () => {
  it('normalises arrays, JSON strings and snake case; drops invalid pairs', () => {
    expect(
      lineTrackingCategories({
        trackingCategories: [
          { category_id: LOCATION, option_id: '7' },
          { categoryId: CLASS, optionId: 3 },
          { categoryId: CLASS, optionId: 4 }, // second option of a category ignored
          { categoryId: 0, optionId: 9 },
        ],
      }),
    ).toEqual(tags([CLASS, 3], [LOCATION, 7]));
    expect(
      lineTrackingCategories({
        trackingCategories: '[{"categoryId":2,"optionId":5}]',
      }),
    ).toEqual(tags([LOCATION, 5]));
    expect(lineTrackingCategories({ trackingCategories: null })).toEqual([]);
    expect(lineTrackingCategories({ trackingCategories: 'nope' })).toEqual([]);
    expect(lineTrackingCategories(undefined)).toEqual([]);
  });
});

describe('commonTrackingCategories', () => {
  it('keeps only the tags every line shares (location per transaction)', () => {
    const lines = [
      { trackingCategories: tags([CLASS, 3], [LOCATION, 7]) },
      { trackingCategories: tags([CLASS, 4], [LOCATION, 7]) },
    ];
    expect(commonTrackingCategories(lines)).toEqual(tags([LOCATION, 7]));
  });

  it('returns nothing when a line is untagged or there are no lines', () => {
    expect(
      commonTrackingCategories([
        { trackingCategories: tags([LOCATION, 7]) },
        {},
      ]),
    ).toEqual([]);
    expect(commonTrackingCategories([])).toEqual([]);
  });
});

describe('findPerTransactionViolation', () => {
  it('accepts the same option on every line, or none at all', () => {
    expect(
      findPerTransactionViolation(
        [
          { trackingCategories: tags([LOCATION, 7]) },
          { trackingCategories: tags([LOCATION, 7], [CLASS, 1]) },
        ],
        LOCATION,
      ),
    ).toBeNull();
    expect(findPerTransactionViolation([{}, {}], LOCATION)).toBeNull();
  });

  it('rejects different options or a partly tagged transaction', () => {
    expect(
      findPerTransactionViolation(
        [
          { index: 1, trackingCategories: tags([LOCATION, 7]) },
          { index: 2, trackingCategories: tags([LOCATION, 8]) },
        ],
        LOCATION,
      ),
    ).toEqual({ indexes: [1, 2], optionIds: [7, 8] });
    expect(
      findPerTransactionViolation(
        [{ trackingCategories: tags([LOCATION, 7]) }, {}],
        LOCATION,
      ),
    ).not.toBeNull();
  });
});

describe('parseReportDimensionFilter', () => {
  it('merges class, location and generic ids in snake or camel case', () => {
    expect(
      parseReportDimensionFilter({
        class_ids: ['3', '4'],
        locationIds: '7',
        'tracking_option_ids[]': '9,3',
        tracking_unassigned_category_ids: ['2'],
        from_date: '2026-01-01',
      }),
    ).toEqual({ optionIds: [3, 4, 7, 9], unassignedCategoryIds: [2] });
  });

  it('returns null without dimension params', () => {
    expect(parseReportDimensionFilter({ from_date: '2026-01-01' })).toBeNull();
    expect(parseReportDimensionFilter({ class_ids: ['x', '-1'] })).toBeNull();
    expect(parseReportDimensionFilter(undefined)).toBeNull();
  });
});

describe('isReportRequestUrl', () => {
  it('matches engine report routes only', () => {
    expect(isReportRequestUrl('/api/reports/profit-loss-sheet?x=1')).toBe(true);
    expect(isReportRequestUrl('/reports/general-ledger')).toBe(true);
    expect(isReportRequestUrl('/api/ob/reports/profit-loss-by-dimension')).toBe(
      false,
    );
    expect(isReportRequestUrl('/api/sale-invoices')).toBe(false);
  });
});

describe('ledger and document SQL conditions', () => {
  it('ANDs categories, ORs options and maps identifiers to UPPER_SNAKE', () => {
    const { sql, bindings } = ledgerRowDimensionCondition(
      { optionIds: [3, 7], unassignedCategoryIds: [1] },
      'accounts_transactions.id',
    );
    const rendered = db
      .select('*')
      .from('accountsTransactions')
      .whereRaw(sql, bindings)
      .toString();

    expect(rendered).toContain(
      '(SELECT COUNT(DISTINCT `DIM_T`.`CATEGORY_ID`) FROM `ACCOUNT_TRANSACTION_TRACKING_CATEGORIES` AS `DIM_T` WHERE `DIM_T`.`ACCOUNT_TRANSACTION_ID` = `ACCOUNTS_TRANSACTIONS`.`ID` AND `DIM_T`.`OPTION_ID` IN (3, 7))',
    );
    expect(rendered).toContain(
      '= (SELECT COUNT(DISTINCT `DIM_O`.`CATEGORY_ID`) FROM `TRACKING_CATEGORY_OPTIONS` AS `DIM_O` WHERE `DIM_O`.`ID` IN (3, 7))',
    );
    expect(rendered).toContain(
      'NOT EXISTS (SELECT 1 FROM `ACCOUNT_TRANSACTION_TRACKING_CATEGORIES` AS `DIM_U` WHERE `DIM_U`.`ACCOUNT_TRANSACTION_ID` = `ACCOUNTS_TRANSACTIONS`.`ID` AND `DIM_U`.`CATEGORY_ID` = 1)',
    );
  });

  it('matches a document when any of its ledger rows match', () => {
    const { sql, bindings } = documentDimensionCondition(
      { optionIds: [7], unassignedCategoryIds: [] },
      'SaleInvoice',
      'sales_invoices.id',
    );
    const rendered = db
      .select('*')
      .from('salesInvoices')
      .whereRaw(sql, bindings)
      .toString();

    expect(rendered).toContain(
      "EXISTS (SELECT 1 FROM `ACCOUNTS_TRANSACTIONS` AS `DIM_AT` WHERE `DIM_AT`.`REFERENCE_TYPE` = 'SaleInvoice' AND `DIM_AT`.`REFERENCE_ID` = `SALES_INVOICES`.`ID`",
    );
    expect(rendered).toContain(
      '`DIM_T`.`ACCOUNT_TRANSACTION_ID` = `DIM_AT`.`ID`',
    );
  });
});

describe('unknown option ids never widen the report', () => {
  const render = (filter: any) => {
    const { sql, bindings } = ledgerRowDimensionCondition(
      filter,
      'accounts_transactions.id',
    );
    return db
      .select('*')
      .from('accountsTransactions')
      .whereRaw(sql, bindings)
      .toString();
  };

  it('resolves the option -> category mapping and reports unknown ids', () => {
    const options = [
      { id: 3, categoryId: CLASS },
      { id: 4, categoryId: CLASS },
      { id: 7, categoryId: LOCATION },
    ];
    expect(
      resolveDimensionFilter(
        { optionIds: [3, 4, 7], unassignedCategoryIds: [] },
        options,
      ),
    ).toEqual({
      optionIds: [3, 4, 7],
      unassignedCategoryIds: [],
      categoryCount: 2,
      unknownOptionIds: [],
    });
    expect(
      resolveDimensionFilter(
        { optionIds: [3, 999], unassignedCategoryIds: [] },
        options,
      ).unknownOptionIds,
    ).toEqual([999]);
  });

  it('a resolved filter with an unknown id matches nothing (1 = 0)', () => {
    const sql = render({
      optionIds: [999],
      unassignedCategoryIds: [],
      categoryCount: 0,
      unknownOptionIds: [999],
    });
    expect(sql).toContain('1 = 0');
    expect(sql).not.toContain('DIM_T');
    // a mix of known and unknown ids is not silently reduced to the known one
    expect(
      render({
        optionIds: [3, 999],
        unassignedCategoryIds: [],
        categoryCount: 1,
        unknownOptionIds: [999],
      }),
    ).toContain('1 = 0');
  });

  it('binds the resolved category count as a constant', () => {
    const sql = render({
      optionIds: [3, 7],
      unassignedCategoryIds: [],
      categoryCount: 2,
      unknownOptionIds: [],
    });
    expect(sql).toContain('`DIM_T`.`OPTION_ID` IN (3, 7)) = 2');
    expect(sql).not.toContain('TRACKING_CATEGORY_OPTIONS');
  });

  it('the unresolved fallback requires every id to exist', () => {
    expect(render({ optionIds: [999], unassignedCategoryIds: [] })).toContain(
      'AND (SELECT COUNT(*) FROM `TRACKING_CATEGORY_OPTIONS` AS `DIM_E` WHERE `DIM_E`.`ID` IN (999)) = 1',
    );
  });
});

describe('mergeDimensionColumns', () => {
  const columns = [
    { key: 'option_3', label: 'Events', optionId: 3 },
    { key: 'not_specified', label: 'Not specified', optionId: null },
    { key: 'total', label: 'Total', optionId: null },
  ];
  const sheet = (income: number, rent: number) => [
    {
      id: 'INCOME',
      name: 'Income',
      nodeType: 'ACCOUNTS',
      total: { amount: income },
      children: [
        {
          id: 40,
          name: 'Sales',
          nodeType: 'ACCOUNT',
          total: { amount: income },
        },
      ],
    },
    {
      id: 'EXPENSES',
      name: 'Expenses',
      nodeType: 'ACCOUNTS',
      total: { amount: rent },
      children: rent
        ? [
            {
              id: 60,
              name: 'Rent',
              nodeType: 'ACCOUNT',
              total: { amount: rent },
            },
          ]
        : [],
    },
  ];

  it('flattens the Total tree and fills every column (missing = 0)', () => {
    const rows = mergeDimensionColumns(
      columns,
      {
        option_3: sheet(300, 0),
        not_specified: sheet(200, 1000),
        total: sheet(500, 1000),
      },
      'total',
    );
    expect(rows.map((r) => [r.name, r.depth])).toEqual([
      ['Income', 0],
      ['Sales', 1],
      ['Expenses', 0],
      ['Rent', 1],
    ]);
    const rent = rows.find((r) => r.name === 'Rent');
    expect(rent.values).toEqual({
      option_3: 0,
      not_specified: 1000,
      total: 1000,
    });
    rows.forEach((row) =>
      expect(row.values.option_3 + row.values.not_specified).toBeCloseTo(
        row.values.total,
      ),
    );
  });
});
