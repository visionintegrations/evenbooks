import type { Knex } from 'knex';

/**
 * Evenbooks M7e: invoice "Viewed" tracking. One row per document and source (the share link or the
 * customer portal) with the first and last view and a count. No per-hit log, no IP address and no
 * user agent. Posts nothing. See docs/evenbooks/design/m7e-portal-finish.md section 1.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_portal_views', (table) => {
    table.increments();
    table.string('resource_type', 30).notNullable();
    table.integer('resource_id').unsigned().notNullable();
    table.string('source', 20).notNullable();
    table.dateTime('first_viewed_at').notNullable();
    table.dateTime('last_viewed_at').notNullable();
    table.integer('view_count').unsigned().notNullable().defaultTo(1);
    table.unique(['resource_type', 'resource_id', 'source'], {
      indexName: 'ob_portal_views_resource_source_unique',
    });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_portal_views');
}
