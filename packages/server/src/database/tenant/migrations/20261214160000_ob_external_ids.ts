import type { Knex } from 'knex';

/**
 * Evenbooks A6: stable external ids. Maps (entity type, source system, external id) to one record.
 * `entity_id` is null only inside an upsert's transaction, while the row serves as its lock.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_external_ids', (table) => {
    table.increments();
    table.string('entity_type', 40).notNullable();
    table.integer('entity_id').unsigned().nullable();
    table.string('source', 100).notNullable();
    table.string('external_id', 255).notNullable();
    table.timestamps();
    table.unique(['entity_type', 'source', 'external_id'], {
      indexName: 'ob_external_ids_type_source_external_unique',
    });
    table.unique(['entity_type', 'entity_id', 'source'], {
      indexName: 'ob_external_ids_type_entity_source_unique',
    });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_external_ids');
}
