import type { Knex } from 'knex';

const TABLE = 'ob_fx_revaluations';
const INDEX = 'ob_fx_revaluations_posted_date_unique';

const dayKey = (value: unknown) =>
  String(value instanceof Date ? value.toISOString() : value).slice(0, 10);

/** MySQL error code of a knex/mysql2 error. */
const errorCode = (e: any): string | undefined =>
  e?.nativeError?.code ?? e?.code;

/**
 * Whether the table exists. Not knex.schema.hasTable(): its information_schema
 * binding skips the engine's UPPER_SNAKE identifier mapper, so it is always
 * false on case-sensitive MySQL. `??` goes through the same mapper as the
 * schema builder, so the name is never hand-written.
 */
const tableExists = async (knex: Knex): Promise<boolean> => {
  try {
    await knex.raw('SELECT 1 FROM ?? LIMIT 0', [TABLE]);
    return true;
  } catch (e) {
    if (errorCode(e) === 'ER_NO_SUCH_TABLE') return false;
    throw e;
  }
};

/** Index names are mapped too (OB_FX_..._INDEX); MySQL compares them case-insensitively. */
const hasIndex = async (knex: Knex, name: string): Promise<boolean> => {
  const result: any = await knex.raw('SHOW INDEX FROM ??', [TABLE]);
  const rows = Array.isArray(result?.[0]) ? result[0] : result;
  const target = name.toUpperCase();
  return (
    Array.isArray(rows) &&
    rows.some(
      (r: any) =>
        String(r?.Key_name ?? r?.keyName ?? r?.KEY_NAME ?? '').toUpperCase() ===
        target,
    )
  );
};

/** Adds an index unless another run added it first (ER_DUP_KEYNAME). */
const addIndex = async (
  knex: Knex,
  name: string,
  build: (table: Knex.AlterTableBuilder) => void,
): Promise<void> => {
  if (await hasIndex(knex, name)) return;
  try {
    await knex.schema.alterTable(TABLE, build);
  } catch (e) {
    if (errorCode(e) !== 'ER_DUP_KEYNAME') throw e;
  }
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
  if (!(await tableExists(knex))) return;
  if (!(await knex.schema.hasColumn(TABLE, 'posted_date'))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.date('posted_date').nullable();
    });
  }
  // Backfill: the newest posted run of each date keeps it, unless a run of
  // that date already holds it (a re-run after a partial apply).
  // Rows come back camelCased by the tenant knex mapper (postedDate).
  const held: Array<{ postedDate?: unknown; posted_date?: unknown }> =
    await knex(TABLE).whereNotNull('posted_date').select('posted_date');
  const seen = new Set<string>(
    held.map((r) => dayKey(r.postedDate ?? r.posted_date)),
  );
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
  await addIndex(knex, INDEX, (table) => {
    table.unique(['posted_date'], { indexName: INDEX });
  });
}

export async function down(knex: Knex): Promise<void> {
  if (!(await tableExists(knex))) return;
  if (await hasIndex(knex, INDEX)) {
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
