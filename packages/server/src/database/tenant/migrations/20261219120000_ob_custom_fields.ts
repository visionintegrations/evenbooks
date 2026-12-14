import type { Knex } from 'knex';

/**
 * Evenbooks M7.4a: custom fields. Definitions, the record/form types each is used for, and one value per
 * (field, record). Fields are deactivated, never deleted. Nothing here posts to the ledger.
 * See docs/evenbooks/design/m7-custom-fields.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_custom_fields', (table) => {
    table.increments();
    table.string('name', 60).notNullable();
    // Copy of `name` while the field is active, NULL when inactive: a unique index on it gives
    // "unique active name" (MySQL allows many NULLs in a unique index).
    table.string('active_name', 60).nullable();
    table.string('data_type', 20).notNullable();
    table.json('options').nullable();
    table.boolean('active').notNullable().defaultTo(true);
    table.integer('sort_order').unsigned().notNullable().defaultTo(0);
    table.integer('created_by').unsigned().nullable();
    table.timestamps();
    table.unique(['active_name'], {
      indexName: 'ob_custom_fields_active_name_unique',
    });
  });

  await knex.schema.createTable('ob_custom_field_targets', (table) => {
    table.increments();
    table
      .integer('field_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('ob_custom_fields');
    table.string('entity_type', 30).notNullable();
    table.boolean('print_on_form').notNullable().defaultTo(false);
    table.unique(['field_id', 'entity_type'], {
      indexName: 'ob_custom_field_targets_field_entity_unique',
    });
  });

  await knex.schema.createTable('ob_custom_field_values', (table) => {
    table.increments();
    table
      .integer('field_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('ob_custom_fields');
    table.string('entity_type', 30).notNullable();
    table.integer('entity_id').unsigned().notNullable();
    table.string('value_text', 255).nullable();
    table.decimal('value_number', 20, 6).nullable();
    table.date('value_date').nullable();
    table.timestamps();
    table.unique(['field_id', 'entity_type', 'entity_id'], {
      indexName: 'ob_custom_field_values_field_entity_unique',
    });
    table.index(['entity_type', 'entity_id'], 'ob_custom_field_values_entity');
    table.index(['field_id', 'value_text'], 'ob_custom_field_values_text');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_custom_field_values');
  await knex.schema.dropTableIfExists('ob_custom_field_targets');
  await knex.schema.dropTableIfExists('ob_custom_fields');
}
