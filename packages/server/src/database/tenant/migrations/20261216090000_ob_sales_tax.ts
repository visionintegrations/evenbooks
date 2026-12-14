import type { Knex } from 'knex';

/**
 * Evenbooks C2: sales tax agencies, rate -> agency mapping, combined-rate components,
 * filing periods and tax payments/adjustments. See docs/evenbooks/design/c2-sales-tax.md.
 * No FK to `tax_rates`: the engine edits a rate by replacing its row, so a subscriber keeps
 * these mappings in step.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_tax_agencies', (table) => {
    table.increments();
    table.string('name', 100).notNullable().unique();
    table.string('filing_frequency', 10).notNullable();
    table.date('start_date').notNullable();
    table.string('reporting_method', 10).notNullable().defaultTo('accrual');
    table.string('registration_number', 50).nullable();
    table
      .integer('liability_account_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('accounts');
    table.boolean('active').notNullable().defaultTo(true);
    table.timestamps();
  });

  await knex.schema.createTable('ob_tax_rate_agencies', (table) => {
    table.increments();
    table.integer('tax_rate_id').unsigned().notNullable().unique();
    table
      .integer('agency_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_tax_agencies');
  });

  await knex.schema.createTable('ob_tax_rate_components', (table) => {
    table.increments();
    table.integer('combined_tax_rate_id').unsigned().notNullable().index();
    table.integer('component_tax_rate_id').unsigned().notNullable().index();
    table.decimal('rate', 13, 3).notNullable();
    table.integer('index').unsigned().notNullable().defaultTo(1);
    table.unique(['combined_tax_rate_id', 'component_tax_rate_id'], {
      indexName: 'ob_tax_rate_components_pair_unique',
    });
  });

  await knex.schema.createTable('ob_tax_filings', (table) => {
    table.increments();
    table
      .integer('agency_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('ob_tax_agencies');
    table.date('period_start').notNullable();
    table.date('period_end').notNullable();
    table.dateTime('filed_at').notNullable();
    table.integer('filed_by').unsigned().nullable();
    table.decimal('collected', 13, 3).notNullable().defaultTo(0);
    table.decimal('adjusted', 13, 3).notNullable().defaultTo(0);
    table.decimal('paid', 13, 3).notNullable().defaultTo(0);
    table.decimal('owed', 13, 3).notNullable().defaultTo(0);
    // Unfiling keeps the row and its snapshot (audit trail). MySQL has no partial indexes,
    // so `active_flag` is 1 while filed and NULL once unfiled: the unique key allows any
    // number of unfiled rows but only one active filing per agency period.
    table.dateTime('unfiled_at').nullable();
    table.integer('unfiled_by').unsigned().nullable();
    table.specificType(
      'active_flag',
      'TINYINT GENERATED ALWAYS AS (IF(`unfiled_at` IS NULL, 1, NULL)) STORED',
    );
    table.unique(['agency_id', 'period_start', 'active_flag'], {
      indexName: 'ob_tax_filings_active_unique',
    });
  });

  await knex.schema.createTable('ob_tax_payments', (table) => {
    table.increments();
    table.string('type', 12).notNullable();
    table
      .integer('agency_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_tax_agencies');
    table.date('period_start').notNullable();
    table.date('period_end').notNullable();
    table.date('date').notNullable().index();
    table.decimal('amount', 13, 3).notNullable();
    table
      .integer('bank_account_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('accounts');
    table
      .integer('account_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('accounts');
    table.string('reason', 30).nullable();
    table.string('reference_no', 100).nullable();
    table.text('memo').nullable();
    table.string('currency_code', 3).notNullable();
    table.integer('user_id').unsigned().nullable();
    table.dateTime('voided_at').nullable();
    table.integer('voided_by').unsigned().nullable();
    table.string('void_reason', 255).nullable();
    table.timestamps();
    table.index(['agency_id', 'period_start']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('ob_tax_payments');
  await knex.schema.dropTable('ob_tax_filings');
  await knex.schema.dropTable('ob_tax_rate_components');
  await knex.schema.dropTable('ob_tax_rate_agencies');
  await knex.schema.dropTable('ob_tax_agencies');
}
