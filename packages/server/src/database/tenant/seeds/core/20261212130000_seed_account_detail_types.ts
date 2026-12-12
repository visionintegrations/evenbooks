import { TenantSeeder } from '@/libs/migration-seed/TenantSeeder';
import { backfillAccountDetailTypes } from '../../../../modules/ob/AccountDetailTypes/AccountDetailTypes.backfill';

/** Evenbooks A3: give the default chart of accounts its detail types (seeds insert with raw knex). */
export default class SeedAccountDetailTypes extends TenantSeeder {
  up(knex) {
    return backfillAccountDetailTypes(knex);
  }
}
