import * as migration from '@/database/tenant/migrations/20261227120000_ob_sales_tax_receipts_credit_notes';

/**
 * Evenbooks P4a: the tax columns on sales receipts and credit memos (D1) match the invoice
 * ones and default to no tax, so existing rows keep their totals and GL.
 */
describe('P4a migration: tax columns on receipts and credit notes', () => {
  const fakeKnex = () => {
    const calls: Array<{ table: string; ops: string[] }> = [];
    const column = (ops: string[], name: string) => {
      const c: any = {
        defaultTo: (v: unknown) => {
          ops.push(`${name}.default(${JSON.stringify(v)})`);
          return c;
        },
      };
      return c;
    };
    const knex: any = {
      schema: {
        alterTable: jest.fn(async (table: string, cb: (t: any) => void) => {
          const ops: string[] = [];
          cb({
            boolean: (n: string) => {
              ops.push(`boolean ${n}`);
              return column(ops, n);
            },
            decimal: (n: string, p: number, s: number) => {
              ops.push(`decimal ${n} ${p},${s}`);
              return column(ops, n);
            },
            dropColumn: (n: string) => ops.push(`drop ${n}`),
          });
          calls.push({ table, ops });
        }),
      },
    };
    return { knex, calls };
  };

  it('up adds is_inclusive_tax and tax_amount_withheld (13,2) defaulting to no tax', async () => {
    const { knex, calls } = fakeKnex();
    await migration.up(knex);

    expect(calls.map((c) => c.table)).toEqual([
      'sales_receipts',
      'credit_notes',
    ]);
    for (const c of calls) {
      expect(c.ops).toEqual([
        'boolean is_inclusive_tax',
        'is_inclusive_tax.default(false)',
        'decimal tax_amount_withheld 13,2',
        'tax_amount_withheld.default(0)',
      ]);
    }
  });

  it('down drops both columns from both tables', async () => {
    const { knex, calls } = fakeKnex();
    await migration.down(knex);

    expect(calls).toEqual([
      {
        table: 'sales_receipts',
        ops: ['drop is_inclusive_tax', 'drop tax_amount_withheld'],
      },
      {
        table: 'credit_notes',
        ops: ['drop is_inclusive_tax', 'drop tax_amount_withheld'],
      },
    ]);
  });
});
