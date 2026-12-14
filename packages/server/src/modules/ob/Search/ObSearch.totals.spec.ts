import knex, { Knex } from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import { ObSearchService } from './ObSearch.service';
import { OB_ENTITY_DEFS } from './ObEntityTypes';

/**
 * Evenbooks P4a: search shows what a sales receipt charged and a credit memo credited (the
 * document total after discount, adjustment and exclusive tax), not the line subtotal.
 */
describe('ObSearch document totals (P4a)', () => {
  let db: Knex;
  beforeAll(() => {
    db = knex({ client: 'mysql2' });
  });
  afterAll(async () => {
    await db.destroy();
  });

  const sql = (type: 'receipt' | 'credit_note', amount: number | null) => {
    const service = new ObSearchService(() => db);
    const query = (service as any).fetchRows(
      OB_ENTITY_DEFS[type],
      'x',
      amount,
      5,
    );
    return query.toSQL();
  };

  it.each(['receipt', 'credit_note'] as const)(
    '%s selects the total expression as amount',
    (type) => {
      const { sql: s } = sql(type, null);
      expect(s).toMatch(/ROUND\(.*DISCOUNT_TYPE.*\) as amount/);
      expect(s).toContain('TAX_AMOUNT_WITHHELD');
      expect(s).toContain('ADJUSTMENT');
    },
  );

  it.each(['receipt', 'credit_note'] as const)(
    '%s matches an amount query against the total',
    (type) => {
      const { sql: s, bindings } = sql(type, 108);
      expect(s).toMatch(/or ROUND\(.*DISCOUNT_TYPE.*\) = \?/);
      expect(bindings).toContain(108);
    },
  );

  it.each(['receipt', 'credit_note'] as const)(
    '%s total references the table alias as the tenant connection writes it',
    (type) => {
      // Tenant connections map identifiers to upper snake case (`t` -> `T`), and MySQL table
      // aliases are case-sensitive on Linux, so the raw total must use the wrapped alias.
      const upper = knex({
        client: 'mysql2',
        ...knexSnakeCaseMappers({ upperCase: true }),
      });
      try {
        const service = new ObSearchService(() => upper);
        const { sql: s } = (service as any)
          .fetchRows(OB_ENTITY_DEFS[type], 'x', 108, 5)
          .toSQL();
        expect(s).toContain('as `T`');
        expect(s).not.toMatch(/\bt\./);
        expect(s).toMatch(/COALESCE\(`T`\.AMOUNT, 0\)/);
      } finally {
        void upper.destroy();
      }
    },
  );

  it('other documents keep their amount column', () => {
    const service = new ObSearchService(() => db);
    const { sql: s } = (service as any)
      .fetchRows(OB_ENTITY_DEFS.bill, 'x', null, 5)
      .toSQL();
    expect(s).toContain('`t`.`amount` as `amount`');
  });
});
