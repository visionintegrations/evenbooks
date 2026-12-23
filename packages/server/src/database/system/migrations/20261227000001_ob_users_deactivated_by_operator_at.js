/**
 * Evenbooks: `users.deactivated_by_operator_at` (system DB), when the system
 * admin deactivated the login. Null when they didn't, or activated it again.
 *
 * It is separate from `active`, which a company also sets for a member who is in
 * no other company. A company can't open a login that has this.
 *
 * Idempotent: the column is added only if it is missing.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasColumn('users', 'deactivated_by_operator_at'))
    return;

  await knex.schema.alterTable('users', (table) => {
    table.dateTime('deactivated_by_operator_at').nullable();
  });
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('users', 'deactivated_by_operator_at')))
    return;

  await knex.schema.alterTable('users', (table) => {
    table.dropColumn('deactivated_by_operator_at');
  });
};
