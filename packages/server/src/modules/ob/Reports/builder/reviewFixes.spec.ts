import knex from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { Ability } from '@casl/ability';
import { ForbiddenException } from '@nestjs/common';
import { BuilderRow, buildReport, toTableData } from './aggregate';
import { buildCatalogue } from './catalogue';
import { compileTransactionFilters } from './compile';
import { validateSpec } from './spec';
import { dateText } from './ReportBuilder.service';
import { ReportBuilderController } from './ReportBuilder.controller';
import { assertRawSourceAbility, canReadAnyReport } from './builderPermissions';

// Evenbooks M7.4d: PR #55 review fixes.

// The PDF renderer needs built workspace packages; the controller tests don't render.
jest.mock('@/modules/FinancialStatements/common/TableSheetPdf', () => ({
  TableSheetPdf: class {},
}));

const db = knex({
  client: 'mysql2',
  ...knexSnakeCaseMappers({ upperCase: true }),
});
const catalogue = buildCatalogue('transactions', []);
const specOf = (raw: any) => {
  const res = validateSpec({ source: 'transactions', ...raw }, (s) =>
    buildCatalogue(s, []),
  );
  if ('error' in res) throw new Error(res.message);
  return res.spec;
};
const role = (rules: Array<[string, string]>) =>
  new Ability(rules.map(([action, subject]) => ({ action, subject })) as any);
const accounts = new Map<number, any>([
  [1, { id: 1, name: 'Sales', accountType: 'income', normal: 'credit' }],
  [3, { id: 3, name: 'Rent', accountType: 'expense', normal: 'debit' }],
]);

describe('M7.4d review fixes: aggregation', () => {
  it('pivots a large row set in linear time with exact totals', () => {
    const n = 60_000;
    const rows: BuilderRow[] = Array.from({ length: n }, (_, i) => ({
      values: { account: `A${i % 7}`, month: '2026-01', amount: 1000n },
    }));
    const started = Date.now();
    const r = buildReport(rows, {
      title: 'T',
      spec: specOf({
        columns: ['account'],
        pivot: {
          rowField: 'account',
          columnField: 'month',
          aggregate: 'sum',
          measure: 'amount',
        },
      }),
      catalogue,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(r.totals!.total).toBe(n);
  });

  it('keeps the TOTAL label when there is no group and the first column is an amount', () => {
    const r = buildReport(
      [
        { values: { amount: 1500n, account: 'Rent' } },
        { values: { amount: 250n, account: 'Rent' } },
      ],
      {
        title: 'T',
        spec: specOf({ columns: ['amount', 'account'] }),
        catalogue,
      },
    );
    expect(r.columns[0]).toEqual({ key: 'group', label: '', type: 'text' });
    expect(r.rows.at(-1)!.cells).toMatchObject({
      group: 'TOTAL',
      amount: 1.75,
    });
  });

  it('formula-escapes spreadsheet exports only, not PDF text', () => {
    const report = buildReport(
      [{ values: { memo: '=SUM(A1)', amount: 1000n } }],
      { title: 'T', spec: specOf({ columns: ['memo', 'amount'] }), catalogue },
    );
    const sheet = toTableData(report);
    const pdf = toTableData(report, { escapeFormulas: false });
    expect(sheet.rows[0].cells[0].value).toBe("'=SUM(A1)");
    expect(pdf.rows[0].cells[0].value).toBe('=SUM(A1)');
  });

  it('reads a DATE value with local getters (no day shift east of UTC)', () => {
    expect(dateText(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(dateText('2026-03-09')).toBe('2026-03-09');
    expect(dateText(null)).toBeNull();
  });
});

describe('M7.4d review fixes: SQL pre-filters for computed fields', () => {
  const compile = (filters: any[]) =>
    compileTransactionFilters(
      specOf({ columns: ['date'], filters }).filters,
      catalogue,
      {
        accounts,
        classCategoryId: null,
        locationCategoryId: null,
        customEntityTypes: [],
      },
    );
  const sqlOf = (filters: any[]) => {
    const qb = db('accounts_transactions').select('id');
    compile(filters).apply(qb);
    const native = qb.toSQL().toNative();
    // The test mapper upper-cases identifiers; compare in lower case.
    return { sql: native.sql.toLowerCase(), bindings: native.bindings };
  };

  it('narrows a contact filter in SQL (line contact, transaction contact, expense payee) and keeps the exact code filter', () => {
    const native = sqlOf([{ field: 'contact', op: 'in', value: [12, 13] }]);
    expect(native.sql).toContain(
      '`accounts_transactions`.`contact_id` in (?, ?)',
    );
    expect(native.sql).toContain('`sib`.`contact_id` in (?, ?)');
    expect(native.sql).toContain('`exp`.`payee_id` in (?, ?)');
    expect(native.bindings).toEqual(
      expect.arrayContaining([12, 13, 'BankDeposit', 'Expense']),
    );
    expect(
      compile([{ field: 'contact', op: 'in', value: [12] }]).code.map(
        (f) => f.field,
      ),
    ).toEqual(['contact']);
    // Empty / not-empty stay code-only (deleted contacts are cleared after the read).
    expect(sqlOf([{ field: 'contact', op: 'is_empty' }]).sql).not.toContain(
      'contact_id',
    );
  });

  it('narrows amount by account normal side and net by debit - credit, values bound as decimals', () => {
    const amount = sqlOf([{ field: 'amount', op: 'gte', value: '5' }]);
    expect(amount.sql).toContain(
      '(coalesce(`accounts_transactions`.`credit`, 0) - coalesce(`accounts_transactions`.`debit`, 0)) >= cast(? as decimal(20,3))',
    );
    expect(amount.sql).toContain(
      '(coalesce(`accounts_transactions`.`debit`, 0) - coalesce(`accounts_transactions`.`credit`, 0)) >= cast(? as decimal(20,3))',
    );
    expect(amount.bindings).toEqual([1, '5', 1, '5']);
    const net = sqlOf([{ field: 'net', op: 'between', value: ['-10', '10'] }]);
    expect(net.bindings).toEqual(['-10', '10']);
    expect(
      sqlOf([{ field: 'amount', op: 'neq', value: '5' }]).sql,
    ).not.toContain('decimal');
  });

  it('treats a NULL debit or credit as 0 in the amount and net pre-filters', () => {
    const lines = [
      'coalesce(`accounts_transactions`.`debit`, 0) - coalesce(`accounts_transactions`.`credit`, 0)',
      'coalesce(`accounts_transactions`.`credit`, 0) - coalesce(`accounts_transactions`.`debit`, 0)',
    ];
    const amount = sqlOf([{ field: 'amount', op: 'gte', value: '5' }]).sql;
    lines.forEach((l) => expect(amount).toContain(l));
    const net = sqlOf([{ field: 'net', op: 'lte', value: '0' }]).sql;
    expect(net).toContain(lines[0]);
    // No bare (nullable) subtraction is left anywhere.
    for (const sql of [amount, net]) {
      expect(sql).not.toMatch(/\(`accounts_transactions`\.`(debit|credit)` -/);
    }
  });

  it('keeps contact-less lines with a NULL reference_type in the contact pre-filter', () => {
    const { sql } = sqlOf([{ field: 'contact', op: 'in', value: [12] }]);
    expect(sql).toContain(
      '(`accounts_transactions`.`reference_type` is null or not `accounts_transactions`.`reference_type` = ?)',
    );
  });
});

describe('M7.4d review fixes: permissions', () => {
  const ledger = role([['read-general-ledger', 'Report']]);
  const customers = role([['View', 'Customer']]);

  it('checks the raw source ability before validation; unknown sources fall through', () => {
    expect(() =>
      assertRawSourceAbility(customers, {
        source: 'transactions',
        columns: ['nope'],
      }),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertRawSourceAbility(ledger, { source: 'transactions' }),
    ).not.toThrow();
    expect(() =>
      assertRawSourceAbility(customers, { source: 'bogus' }),
    ).not.toThrow();
  });

  it('run and validate refuse an unrunnable source before validating the spec', async () => {
    const builder: any = { validate: jest.fn(), run: jest.fn() };
    const ctrl = new ReportBuilderController(builder, {} as any, {} as any);
    const req: any = { ability: customers };
    const dto = { spec: { source: 'transactions', columns: ['nope'] } };
    await expect(ctrl.validate(dto, req)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(ctrl.run(dto, req, {} as any)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(builder.validate).not.toHaveBeenCalled();
  });

  it('report groups are readable with any builder source or any report ability', () => {
    expect(canReadAnyReport(customers)).toBe(true);
    expect(canReadAnyReport(role([['read-balance-sheet', 'Report']]))).toBe(
      true,
    );
    expect(canReadAnyReport(role([['View', 'Invoice']]))).toBe(false);
    expect(canReadAnyReport(undefined)).toBe(false);
  });
});
