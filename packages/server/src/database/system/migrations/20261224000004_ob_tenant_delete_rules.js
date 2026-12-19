/**
 * Evenbooks (system DB). What happens to the rows of a company when it is deleted: its
 * subscriptions, API keys, invitations, imports and bank connections go with it; its users stay,
 * without a first company.
 *
 * Idempotent: MySQL commits each step on its own, so every run looks at the keys that are there. A
 * re-run completes what a stopped run left out, and is a no-op when all rules are in place.
 *
 * A row of a company that is gone (possible after an import without key checks) would refuse the new
 * key. It is deleted, or for a user unlinked, as the rule would have done.
 */
const RULES = {
  subscription_plan_subscriptions: 'CASCADE',
  api_keys: 'CASCADE',
  user_invites: 'CASCADE',
  imports: 'CASCADE',
  plaid_items: 'CASCADE',
  users: 'SET NULL',
};

// What MySQL reports for a key without a rule depends on the server; both mean the same.
const NO_RULE = ['RESTRICT', 'NO ACTION'];

// Written in full: the knex name mapper changes the case of names given to the query builder, and
// table names are case-sensitive on some servers.
const quote = (name) => `\`${name}\``;

const tableName = async (knex, name) => {
  const [rows] = await knex.raw(
    `SELECT table_name AS n FROM information_schema.tables
      WHERE table_schema = DATABASE() AND LOWER(table_name) = ?`,
    [name],
  );
  return rows.length ? (rows[0].n ?? rows[0].N) : null;
};

/** The keys from the table's `tenant_id` to the companies. */
const tenantKeys = async (knex, table) => {
  const [rows] = await knex.raw(
    `SELECT k.constraint_name AS n, r.delete_rule AS d
      FROM information_schema.key_column_usage k
      JOIN information_schema.referential_constraints r
        ON r.constraint_schema = k.constraint_schema
        AND r.constraint_name = k.constraint_name
        AND r.table_name = k.table_name
      WHERE k.table_schema = DATABASE() AND k.table_name = ?
        AND LOWER(k.column_name) = 'tenant_id'
        AND LOWER(k.referenced_table_name) = 'tenants'`,
    [table],
  );
  return rows.map((row) => ({ name: row.n ?? row.N, rule: row.d ?? row.D }));
};

const setRule = async (knex, name, accepted, clause) => {
  const table = await tableName(knex, name);
  const tenants = await tableName(knex, 'tenants');
  if (!table || !tenants) return;

  const keys = await tenantKeys(knex, table);
  if (keys.length === 1 && accepted.includes(keys[0].rule)) return;

  for (const key of keys) {
    await knex.raw(
      `ALTER TABLE ${quote(table)} DROP FOREIGN KEY ${quote(key.name)}`,
    );
  }
  const orphans = `${quote(table)} t LEFT JOIN ${quote(tenants)} c ON c.id = t.tenant_id`;
  const orphaned = 'WHERE t.tenant_id IS NOT NULL AND c.id IS NULL';
  await knex.raw(
    RULES[name] === 'CASCADE'
      ? `DELETE t FROM ${orphans} ${orphaned}`
      : `UPDATE ${orphans} SET t.tenant_id = NULL ${orphaned}`,
  );
  // The name knex gives it, so `dropForeign` finds it.
  const key = keys[0]?.name ?? `${table}_tenant_id_foreign`;
  await knex.raw(
    `ALTER TABLE ${quote(table)} ADD CONSTRAINT ${quote(key)}
      FOREIGN KEY (tenant_id) REFERENCES ${quote(tenants)} (id) ${clause}`,
  );
};

exports.up = async (knex) => {
  for (const [name, rule] of Object.entries(RULES)) {
    await setRule(knex, name, [rule], `ON DELETE ${rule}`);
  }
};

exports.down = async (knex) => {
  for (const name of Object.keys(RULES)) {
    await setRule(knex, name, NO_RULE, '');
  }
};
