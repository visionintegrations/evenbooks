import type { Knex } from 'knex';

const TABLE = 'ob_fx_revaluations';
const INDEX = 'ob_fx_revaluations_posted_date_unique';

const dayKey = (value: unknown) =>
  String(value instanceof Date ? value.toISOString() : value).slice(0, 10);

const hasIndex = async (knex: Knex): Promise<boolean> => {
  const result: any = await knex.raw(
    `SHOW INDEX FROM \`${TABLE}\` WHERE Key_name = ?`,
    [INDEX],
  );
  const rows = Array.isArray(result) ? result[0] : result;
  return Array.isArray(rows) && rows.length > 0;
};

/**
 * Evenbooks M8-FX R8: at most one posted revaluation per date. `posted_date`
 * equals `date` while the run is posted and is NULL once voided; the unique
 * index makes a concurrent second run of the same date fail instead of
 * posting twice. Additive (the 1b table migration already ran on some stacks).
 * Re-run safe: each step (column, backfill, index) checks what is already
 * there, so a partially applied run completes on the next migrate.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) return;
  if (!(await knex.schema.hasColumn(TABLE, 'posted_date'))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.date('posted_date').nullable();
    });
  }
  // Backfill: the newest posted run of each date keeps it, unless a run of
  // that date already holds it (a re-run after a partial apply).
  const held: Array<{ posted_date: unknown }> = await knex(TABLE)
    .whereNotNull('posted_date')
    .select('posted_date');
  const seen = new Set<string>(held.map((r) => dayKey(r.posted_date)));
  const posted: Array<{ id: number; date: unknown; posted_date?: unknown }> =
    await knex(TABLE)
      .whereNull('voided_at')
      .whereNull('posted_date')
      .orderBy('id', 'desc')
      .select('id', 'date');
  for (const run of posted) {
    const key = dayKey(run.date);
    if (seen.has(key)) continue;
    seen.add(key);
    await knex(TABLE)
      .where('id', run.id)
      .update({ posted_date: knex.ref('date') });
  }
  if (!(await hasIndex(knex))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.unique(['posted_date'], { indexName: INDEX });
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) return;
  if (await hasIndex(knex)) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.dropUnique(['posted_date'], INDEX);
    });
  }
  if (await knex.schema.hasColumn(TABLE, 'posted_date')) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.dropColumn('posted_date');
    });
  }
}
