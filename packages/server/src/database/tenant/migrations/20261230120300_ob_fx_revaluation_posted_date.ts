import type { Knex } from 'knex';

/**
 * Evenbooks M8-FX R8: at most one posted revaluation per date. `posted_date`
 * equals `date` while the run is posted and is NULL once voided; the unique
 * index makes a concurrent second run of the same date fail instead of
 * posting twice. Additive (the 1b table migration already ran on some stacks).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ob_fx_revaluations', (table) => {
    table.date('posted_date').nullable();
  });
  // Backfill: the newest posted run of each date keeps it.
  const posted: Array<{ id: number; date: unknown }> = await knex(
    'ob_fx_revaluations',
  )
    .whereNull('voided_at')
    .orderBy('id', 'desc')
    .select('id', 'date');
  const seen = new Set<string>();
  for (const run of posted) {
    const key = String(
      run.date instanceof Date ? run.date.toISOString() : run.date,
    ).slice(0, 10);
    if (seen.has(key)) continue;
    seen.add(key);
    await knex('ob_fx_revaluations')
      .where('id', run.id)
      .update({ posted_date: knex.ref('date') });
  }
  await knex.schema.alterTable('ob_fx_revaluations', (table) => {
    table.unique(['posted_date'], {
      indexName: 'ob_fx_revaluations_posted_date_unique',
    });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ob_fx_revaluations', (table) => {
    table.dropUnique(['posted_date'], 'ob_fx_revaluations_posted_date_unique');
    table.dropColumn('posted_date');
  });
}
