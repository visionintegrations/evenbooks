/**
 * Evenbooks: adds the missing unique index on payment_links.link_id.
 *
 * The earlier payments migration looked the table up with knex.schema.hasTable(), which skips the
 * engine's UPPER_SNAKE identifier mapper and so never finds PAYMENT_LINKS on case-sensitive MySQL.
 * The index was skipped while that migration was recorded as applied. This migration adds it.
 *
 * - Table, column and index names go through `??`, so the engine's mapper applies whatever the case.
 * - A no-op when a unique index on link_id alone already exists (the name is compared without case).
 * - Safe to run twice.
 * - When duplicate link_id values exist it stops and changes nothing; the message gives only a count.
 */
const TABLE = 'payment_links';
const COLUMN = 'link_id';
const INDEX = 'payment_links_link_id_unique';

const errorCode = (e) =>
  (e && (e.code || (e.nativeError && e.nativeError.code))) || undefined;

const tableExists = async (knex) => {
  try {
    await knex.raw('SELECT 1 FROM ?? LIMIT 0', [TABLE]);
    return true;
  } catch (e) {
    if (errorCode(e) === 'ER_NO_SUCH_TABLE') return false;
    throw e;
  }
};

const pick = (r, ...keys) => {
  for (const k of keys) if (r && r[k] !== undefined) return r[k];
  return undefined;
};

/** Rows of SHOW INDEX, normalised (the mapper may camelCase the keys). */
const indexRows = async (knex) => {
  const result = await knex.raw('SHOW INDEX FROM ??', [TABLE]);
  const rows = Array.isArray(result && result[0]) ? result[0] : result;
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    name: String(
      pick(r, 'Key_name', 'keyName', 'KEY_NAME') || '',
    ).toUpperCase(),
    unique: Number(pick(r, 'Non_unique', 'nonUnique', 'NON_UNIQUE')) === 0,
    column: String(
      pick(r, 'Column_name', 'columnName', 'COLUMN_NAME') || '',
    ).toUpperCase(),
  }));
};

const hasLinkIdUnique = async (knex) => {
  const rows = await indexRows(knex);
  if (rows.some((r) => r.name === INDEX.toUpperCase())) return true;
  // Any other unique index made only of link_id does the same job.
  const byName = new Map();
  for (const r of rows) {
    const cols = byName.get(r.name) || { unique: r.unique, columns: [] };
    cols.columns.push(r.column);
    byName.set(r.name, cols);
  }
  return [...byName.values()].some(
    (i) =>
      i.unique &&
      i.columns.length === 1 &&
      i.columns[0] === COLUMN.toUpperCase(),
  );
};

exports.up = async (knex) => {
  if (!(await tableExists(knex))) return;
  if (await hasLinkIdUnique(knex)) return;

  const res = await knex.raw(
    'SELECT COUNT(*) AS n FROM (SELECT ?? FROM ?? WHERE ?? IS NOT NULL GROUP BY ?? HAVING COUNT(*) > 1) d',
    [COLUMN, TABLE, COLUMN, COLUMN],
  );
  const rows = Array.isArray(res && res[0]) ? res[0] : res;
  const first = (Array.isArray(rows) ? rows[0] : rows) || {};
  const duplicates = Number(pick(first, 'n', 'N') || 0);
  if (duplicates > 0) {
    throw new Error(
      `Cannot add the unique index on ${TABLE}.${COLUMN}: ${duplicates} link_id value(s) appear more than once. Nothing was changed.`,
    );
  }

  try {
    await knex.schema.alterTable(TABLE, (table) => {
      table.unique([COLUMN], { indexName: INDEX });
    });
  } catch (e) {
    // Another run added it first.
    if (errorCode(e) !== 'ER_DUP_KEYNAME') throw e;
  }
};

exports.down = async (knex) => {
  if (!(await tableExists(knex))) return;
  const rows = await indexRows(knex);
  if (rows.some((r) => r.name === INDEX.toUpperCase())) {
    await knex.raw('ALTER TABLE ?? DROP INDEX ??', [TABLE, INDEX]);
  }
};
