import type { Knex } from 'knex';
import { resolveDefaultDetailType } from './AccountDetailTypes.catalogue';

/** The tenant knex maps result columns to camelCase; accept both spellings. */
export interface BackfillAccountRow {
  id: number;
  slug: string | null;
  accountType?: string;
  account_type?: string;
}

/** Groups account ids by the default detail type they should get. Unknown account types are skipped. */
export function planDetailTypeBackfill(
  rows: BackfillAccountRow[],
): Map<string, number[]> {
  const plan = new Map<string, number[]>();
  for (const row of rows) {
    const detailType = resolveDefaultDetailType(
      row.accountType ?? row.account_type,
      row.slug,
    );
    if (!detailType) continue;
    plan.set(detailType, [...(plan.get(detailType) || []), row.id]);
  }
  return plan;
}

/**
 * Assigns the default detail type to every account that has none. Idempotent.
 * Used by the tenant migration (existing organizations) and the tenant seed (new organizations).
 */
export async function backfillAccountDetailTypes(knex: Knex): Promise<number> {
  const rows: BackfillAccountRow[] = await knex('accounts')
    .whereNull('detail_type')
    .select('id', 'slug', 'account_type');
  let updated = 0;
  for (const [detailType, ids] of planDetailTypeBackfill(rows)) {
    updated += await knex('accounts')
      .whereIn('id', ids)
      .whereNull('detail_type')
      .update({ detail_type: detailType });
  }
  return updated;
}
