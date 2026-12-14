import knexFactory, { Knex } from 'knex';
import {
  down,
  up,
} from '@/database/tenant/migrations/20261216090000_ob_sales_tax';

/**
 * Compiles the C2 migration to MySQL DDL without a database and checks every generated
 * identifier (tables, indexes, foreign keys) fits MySQL's 64-character limit.
 */
const compile = async (fn: (k: Knex) => Promise<void>) => {
  const real = knexFactory({ client: 'mysql2' });
  const sql: string[] = [];
  const schema = new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        (...args: any[]) => {
          const builder = (real.schema as any)[method](...args);
          sql.push(...builder.toSQL().map((s: { sql: string }) => s.sql));
          return Promise.resolve();
        },
    },
  );
  await fn({ schema } as unknown as Knex);
  await real.destroy();
  return sql;
};

const identifiers = (sql: string[]) =>
  sql.flatMap((s) => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1]));

describe('C2 sales tax migration', () => {
  it('uses identifiers of 64 characters or fewer', async () => {
    const sql = await compile(up);
    expect(sql.length).toBeGreaterThan(5);
    const tooLong = identifiers(sql).filter((id) => id.length > 64);
    expect(tooLong).toEqual([]);
  });

  it('names the component pair unique index explicitly', async () => {
    const sql = (await compile(up)).join('\n');
    expect(sql).toContain('ob_tax_rate_components_pair_unique');
  });

  it('allows one active filing per agency period (generated flag in a unique key)', async () => {
    const sql = (await compile(up)).join('\n');
    expect(sql).toContain(
      '`active_flag` TINYINT GENERATED ALWAYS AS (IF(`unfiled_at` IS NULL, 1, NULL)) STORED',
    );
    expect(sql).toMatch(
      /add unique `ob_tax_filings_active_unique`\(`agency_id`, `period_start`, `active_flag`\)/,
    );
  });

  it('drops every table it creates', async () => {
    const created = (await compile(up))
      .map((s) => s.match(/^create table `([^`]+)`/)?.[1])
      .filter(Boolean);
    const dropped = (await compile(down))
      .map((s) => s.match(/^drop table `([^`]+)`/)?.[1])
      .filter(Boolean);
    expect([...dropped].sort()).toEqual([...created].sort());
  });
});
