/**
 * Evenbooks: adds an index on ob_auth_events.event, for reads that filter the audit events by kind
 * (the system admin page's last sign-in per company).
 *
 * Table, column and index names go through `??` or the schema builder, so the engine's identifier
 * mapper applies; index names are compared without case. Safe to run twice.
 */
const TABLE = 'ob_auth_events';
const INDEX = 'ob_auth_events_event';

const errorCode = (e) =>
  (e && (e.code || (e.nativeError && e.nativeError.code))) || undefined;

/** Not knex.schema.hasTable(): its information_schema binding skips the identifier mapper. */
const tableExists = async (knex) => {
  try {
    await knex.raw('SELECT 1 FROM ?? LIMIT 0', [TABLE]);
    return true;
  } catch (e) {
    if (errorCode(e) === 'ER_NO_SUCH_TABLE') return false;
    throw e;
  }
};

const indexExists = async (knex) => {
  const result = await knex.raw('SHOW INDEX FROM ??', [TABLE]);
  const rows = Array.isArray(result && result[0]) ? result[0] : result;
  // The mapper may change the case of the result's keys.
  return (Array.isArray(rows) ? rows : []).some(
    (r) =>
      String(r.Key_name || r.keyName || r.KEY_NAME || '').toUpperCase() ===
      INDEX.toUpperCase(),
  );
};

exports.up = async (knex) => {
  if (!(await tableExists(knex)) || (await indexExists(knex))) return;
  try {
    await knex.schema.alterTable(TABLE, (table) => {
      table.index(['event'], INDEX);
    });
  } catch (e) {
    // Another run added it first.
    if (errorCode(e) !== 'ER_DUP_KEYNAME') throw e;
  }
};

exports.down = async (knex) => {
  if (!(await tableExists(knex)) || !(await indexExists(knex))) return;
  await knex.raw('ALTER TABLE ?? DROP INDEX ??', [TABLE, INDEX]);
};
