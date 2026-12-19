/**
 * Evenbooks M7a: online payments (system DB). See docs/evenbooks/design/m7-portal-payments.md.
 *
 * - `ob_payment_routes` maps a provider checkout reference to its tenant and intent, so a webhook
 *   finds its tenant without trusting event metadata (and the return page by `public_ref`).
 * - A unique index on `payment_links.link_id`: public token lookups were unindexed, and the index
 *   also guarantees token uniqueness.
 *
 * Idempotent: every step is guarded, so a re-run on a DB where it already (partly) ran is a no-op.
 */
const LINK_ID_INDEX = 'payment_links_link_id_unique';

const hasIndex = async (knex, table, indexName) => {
  const rows = await knex('information_schema.statistics')
    .whereRaw('table_schema = DATABASE()')
    .andWhere({ table_name: table, index_name: indexName })
    .first();
  return !!rows;
};

/**
 * Whether a table exists, whatever its case. Not knex.schema.hasTable(): its information_schema
 * binding skips the engine's identifier mapper. `??` goes through the same mapper as the builder.
 */
const tableExists = async (knex, name) => {
  try {
    await knex.raw('SELECT 1 FROM ?? LIMIT 0', [name]);
    return true;
  } catch (e) {
    const code = e && (e.code || (e.nativeError && e.nativeError.code));
    if (code === 'ER_NO_SUCH_TABLE') return false;
    throw e;
  }
};

exports.up = async (knex) => {
  if (!(await tableExists(knex, 'ob_payment_routes'))) {
    await knex.schema.createTable('ob_payment_routes', (table) => {
      table.increments();
      table.string('provider', 20).notNullable();
      table.string('provider_ref', 100).notNullable();
      table.bigInteger('tenant_id').unsigned().notNullable().index();
      table.integer('intent_id').unsigned().notNullable();
      // The intent's public reference, so the public return page finds its tenant too.
      table.string('public_ref', 64).notNullable().unique();
      table.dateTime('created_at').nullable();
      table.unique(['provider', 'provider_ref']);
    });
  }
  if (
    (await knex.schema.hasTable('payment_links')) &&
    !(await hasIndex(knex, 'payment_links', LINK_ID_INDEX))
  ) {
    await knex.schema.alterTable('payment_links', (table) => {
      table.unique(['link_id'], { indexName: LINK_ID_INDEX });
    });
  }
};

exports.down = async (knex) => {
  if (
    (await knex.schema.hasTable('payment_links')) &&
    (await hasIndex(knex, 'payment_links', LINK_ID_INDEX))
  ) {
    await knex.schema.alterTable('payment_links', (table) => {
      table.dropUnique(['link_id'], LINK_ID_INDEX);
    });
  }
  await knex.schema.dropTableIfExists('ob_payment_routes');
};
