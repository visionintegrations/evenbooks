import type { Knex } from 'knex';

/**
 * Evenbooks A6: stable external ids. Maps (entity type, source system, external id) to one record.
 * The (type, entity, source) unique key tolerates many NULL entity ids (MySQL allows repeated NULLs).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_external_ids', (table) => {
    table.increments();
    table.string('entity_type', 40).notNullable();
    // NULL while an upsert's claim row is unfilled (see ExternalIdsService.upsert).
    table.integer('entity_id').unsigned().nullable();
    table.dateTime('claimed_at').nullable();
    table.string('claim_token', 36).nullable();
    // Binary collation: external ids are case-sensitive (tenant DBs default to utf8_general_ci).
    table.string('source', 100).notNullable().collate('utf8_bin');
    table.string('external_id', 255).notNullable().collate('utf8_bin');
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
