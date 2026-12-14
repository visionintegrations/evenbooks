/**
 * M7a migrations are idempotent: a re-run where they already (partly) ran is a no-op, and down()
 * only drops what exists. A system DB left with the routes table must not make --migrate loop.
 */
const systemMigration = require('@/database/system/migrations/20261219120000_ob_payments_system.js');
import * as tenantMigration from '@/database/tenant/migrations/20261219120000_ob_payments';

const fakeKnex = (tables: string[], indexes: string[]) => {
  const schema = {
    hasTable: jest.fn((t: string) => Promise.resolve(tables.includes(t))),
    createTable: jest.fn(() => Promise.resolve()),
    alterTable: jest.fn(() => Promise.resolve()),
    dropTableIfExists: jest.fn(() => Promise.resolve()),
  };
  const knex: any = jest.fn(() => {
    let name = '';
    const b: any = {
      whereRaw: () => b,
      andWhere: (w: { index_name: string }) => {
        name = w.index_name;
        return b;
      },
      first: () =>
        Promise.resolve(
          indexes.includes(name) ? { index_name: name } : undefined,
        ),
    };
    return b;
  });
  knex.schema = schema;
  return { knex, schema };
};

describe('Evenbooks M7a migrations are idempotent', () => {
  it('system up() creates the routes table and link index on a fresh DB', async () => {
    const { knex, schema } = fakeKnex(['payment_links'], []);
    await systemMigration.up(knex);
    expect(schema.createTable).toHaveBeenCalledWith(
      'ob_payment_routes',
      expect.any(Function),
    );
    expect(schema.alterTable).toHaveBeenCalledWith(
      'payment_links',
      expect.any(Function),
    );
  });

  it('system up() is a no-op when it already ran', async () => {
    const { knex, schema } = fakeKnex(
      ['payment_links', 'ob_payment_routes'],
      ['payment_links_link_id_unique'],
    );
    await systemMigration.up(knex);
    expect(schema.createTable).not.toHaveBeenCalled();
    expect(schema.alterTable).not.toHaveBeenCalled();
  });

  it('system down() skips the missing index and still drops the table', async () => {
    const { knex, schema } = fakeKnex(['payment_links'], []);
    await systemMigration.down(knex);
    expect(schema.alterTable).not.toHaveBeenCalled();
    expect(schema.dropTableIfExists).toHaveBeenCalledWith('ob_payment_routes');
  });

  it('system down() drops the index when present', async () => {
    const { knex, schema } = fakeKnex(
      ['payment_links', 'ob_payment_routes'],
      ['payment_links_link_id_unique'],
    );
    await systemMigration.down(knex);
    expect(schema.alterTable).toHaveBeenCalledWith(
      'payment_links',
      expect.any(Function),
    );
  });

  it('tenant up() creates only the missing tables', async () => {
    const { knex, schema } = fakeKnex(['ob_payment_intents'], []);
    await tenantMigration.up(knex);
    const created = schema.createTable.mock.calls.map((c: unknown[]) => c[0]);
    expect(created).toEqual([
      'ob_payment_events',
      'ob_invoice_payment_options',
    ]);
  });

  it('tenant down() drops all three tables, guarded', async () => {
    const { knex, schema } = fakeKnex([], []);
    await tenantMigration.down(knex);
    expect(schema.dropTableIfExists).toHaveBeenCalledTimes(3);
  });
});
