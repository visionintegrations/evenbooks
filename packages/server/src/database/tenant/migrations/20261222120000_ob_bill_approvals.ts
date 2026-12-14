import type { Knex } from 'knex';

/**
 * Evenbooks M7.4b: bill approval history (tenant DB). Append-only: the latest row per bill is its
 * current approval state. `bill_id` has no foreign key on purpose, so the history survives when a
 * draft bill is deleted. Settings live in the engine settings store (group `ob_bill_approval`).
 * See docs/evenbooks/design/m7-bill-approvals.md.
 *
 * Idempotent: the table is created only if missing.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('ob_bill_approvals'))) {
    await knex.schema.createTable('ob_bill_approvals', (table) => {
      table.increments();
      table.integer('bill_id').unsigned().notNullable().index();
      // pending | approved | rejected | withdrawn | bypassed
      table.string('status', 12).notNullable().index();
      // The approval is bound to the vendor, currency and base amount of the bill it was given for.
      table.integer('vendor_id').unsigned().nullable();
      table.decimal('amount', 13, 3).notNullable();
      table.string('currency_code', 3).nullable();
      table.decimal('base_amount', 13, 3).notNullable();
      table.integer('requested_by').unsigned().nullable();
      table.dateTime('requested_at').nullable();
      table.integer('decided_by').unsigned().nullable();
      table.dateTime('decided_at').nullable();
      table.string('note', 500).nullable();
      table.timestamps();
      table.index(['bill_id', 'id']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_bill_approvals');
}
