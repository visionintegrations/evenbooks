/**
 * Evenbooks M8a: sign-in security (system DB). See docs/evenbooks/design/m8-security-mfa.md.
 *
 * - `users.tokens_valid_after` (millisecond precision): a session token issued before this time
 *   is refused. Set on password reset, two-step turned off or reset, and "sign out everywhere".
 * - `ob_auth_events`: sign-in and two-step audit events. They live in the system DB because the
 *   subject is the system user and several events (failed sign-ins, self-service two-step
 *   changes) belong to no company. Never holds codes, secrets or tokens.
 *
 * Idempotent: every step is guarded, so a re-run on a DB where it already (partly) ran is a no-op.
 */
/**
 * Whether a table exists, whatever its case. Not knex.schema.hasTable(): its information_schema
 * binding skips the engine's identifier mapper. `??` goes through the same mapper as the builder.
 */
const tableExists = async (knex, name) => {
  try {
    await knex.raw('SELECT 1 FROM ?? LIMIT 0', [name]);
    return true;
  } catch (e) {
    const code = e && (e.code || (e.nativeError && e.nativeError.code));
    if (code === 'ER_NO_SUCH_TABLE') return false;
    throw e;
  }
};

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('users', 'tokens_valid_after'))) {
    await knex.schema.alterTable('users', (table) => {
      table.dateTime('tokens_valid_after', { precision: 3 }).nullable();
    });
  }
  if (!(await tableExists(knex, 'ob_auth_events'))) {
    await knex.schema.createTable('ob_auth_events', (table) => {
      table.bigIncrements();
      table.integer('user_id').unsigned().nullable();
      table.integer('actor_user_id').unsigned().nullable();
      table.bigInteger('tenant_id').unsigned().nullable();
      table.string('event', 40).notNullable();
      table.text('detail').nullable();
      table.string('ip', 64).nullable();
      table.string('user_agent', 255).nullable();
      table.dateTime('created_at').notNullable();
      table.index(['tenant_id', 'created_at'], 'ob_auth_events_tenant_created');
      table.index(['user_id', 'created_at'], 'ob_auth_events_user_created');
    });
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('ob_auth_events');
  if (await knex.schema.hasColumn('users', 'tokens_valid_after')) {
    await knex.schema.alterTable('users', (table) => {
      table.dropColumn('tokens_valid_after');
    });
  }
};
