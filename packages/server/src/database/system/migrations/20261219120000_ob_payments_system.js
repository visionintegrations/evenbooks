/**
 * Evenbooks M7a: online payments (system DB). See docs/evenbooks/design/m7-portal-payments.md.
 *
 * - `ob_payment_routes` maps a provider checkout reference to its tenant and intent, so a webhook
 *   finds its tenant without trusting event metadata (and the return page by `public_ref`).
 * - A unique index on `payment_links.link_id`: public token lookups were unindexed, and the index
 *   also guarantees token uniqueness.
 */
exports.up = async (knex) => {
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
  await knex.schema.alterTable('payment_links', (table) => {
    table.unique(['link_id'], { indexName: 'payment_links_link_id_unique' });
  });
};

exports.down = async (knex) => {
  await knex.schema.alterTable('payment_links', (table) => {
    table.dropUnique(['link_id'], 'payment_links_link_id_unique');
  });
  await knex.schema.dropTableIfExists('ob_payment_routes');
};
