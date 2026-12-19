/**
 * Evenbooks system admin (system DB). `ob_mail_failures`: the last emails that could not be sent.
 * Only a short code, the SMTP status and the domain of the recipient: never an address, a subject,
 * a body or the text of the mail server. The server keeps the newest rows only.
 *
 * Additive and idempotent: a re-run on a DB where it already ran is a no-op.
 */
// The knex name mapper upper-cases table names but not the argument of hasTable, and the lookup is
// case-sensitive on some servers, so look for both.
const hasFailures = async (knex) =>
  (await knex.schema.hasTable('ob_mail_failures')) ||
  (await knex.schema.hasTable('OB_MAIL_FAILURES'));

exports.up = async (knex) => {
  if (!(await hasFailures(knex))) {
    await knex.schema.createTable('ob_mail_failures', (table) => {
      table.bigIncrements();
      table.string('error_code', 40).notNullable();
      table.smallint('smtp_status').unsigned().nullable();
      table.string('recipient_domain', 100).nullable();
      table.dateTime('created_at').notNullable();
    });
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('ob_mail_failures');
};
