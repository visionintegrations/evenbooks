import type { Knex } from 'knex';

/**
 * Evenbooks M7-3d: vehicles, trips and effective-dated standard mileage rates.
 * Trips post nothing. See docs/evenbooks/design/m7-po-1099-mileage.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_vehicles', (table) => {
    table.increments();
    table.string('name', 100).notNullable();
    table.string('description', 1000).nullable();
    table.boolean('active').notNullable().defaultTo(true);
    table.timestamps();
  });

  await knex.schema.createTable('ob_trips', (table) => {
    table.increments();
    table.date('trip_date').notNullable();
    // No cascade: a vehicle with trips can't be deleted (VEHICLE_IN_USE).
    table
      .integer('vehicle_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('ob_vehicles');
    // > 0 is enforced by the service (TRIP_MILES_INVALID).
    table.decimal('miles', 10, 2).notNullable();
    table.string('purpose_type', 10).notNullable();
    table.string('purpose', 1000).nullable();
    table.string('start_place', 255).nullable();
    table.string('end_place', 255).nullable();
    table
      .integer('customer_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('contacts');
    table.boolean('billable').notNullable().defaultTo(false);
    // System DB user id (no cross-database foreign key).
    table.integer('user_id').unsigned().nullable();
    table.timestamps();
    table.index(['trip_date']);
    table.index(['vehicle_id', 'trip_date']);
    table.index(['customer_id', 'billable']);
  });

  await knex.schema.createTable('ob_mileage_rates', (table) => {
    table.increments();
    table.date('effective_from').notNullable().unique();
    table.decimal('rate_per_mile', 13, 4).notNullable();
    table.timestamps();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_mileage_rates');
  await knex.schema.dropTableIfExists('ob_trips');
  await knex.schema.dropTableIfExists('ob_vehicles');
}
