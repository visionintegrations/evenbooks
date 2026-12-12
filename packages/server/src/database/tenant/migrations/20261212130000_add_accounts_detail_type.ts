import type { Knex } from 'knex';
import { backfillAccountDetailTypes } from '../../../modules/ob/AccountDetailTypes/AccountDetailTypes.backfill';

/** Evenbooks A3: QuickBooks-style account detail type, backfilled with defaults for existing accounts. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('accounts', (table) => {
    table.string('detail_type', 64).nullable().index();
  });
  await backfillAccountDetailTypes(knex);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('accounts', (table) => {
    table.dropIndex(['detail_type']);
    table.dropColumn('detail_type');
  });
}
