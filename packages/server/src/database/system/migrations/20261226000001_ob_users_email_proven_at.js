/**
 * Evenbooks: `users.email_proven_at` (system DB), when the owner of the login
 * last showed that they read the mail of its current email. Null until then.
 *
 * It is separate from `verified`, which is also true when email confirmation is
 * turned off. Logins that exist already start without it.
 *
 * Idempotent: the column is added only if it is missing.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasColumn('users', 'email_proven_at')) return;

  await knex.schema.alterTable('users', (table) => {
    table.dateTime('email_proven_at').nullable();
  });
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('users', 'email_proven_at'))) return;

  await knex.schema.alterTable('users', (table) => {
    table.dropColumn('email_proven_at');
  });
};
