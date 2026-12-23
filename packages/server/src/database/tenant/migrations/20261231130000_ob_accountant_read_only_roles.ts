import { Knex } from 'knex';

// Evenbooks: the built-in Accountant and Read-only roles for existing
// companies, and the permissions split off from Preferences/Mutate. What the
// two roles may do is defined in modules/ob/Permissions/PredefinedRoles.ts.
const ROLES = [
  {
    slug: 'accountant',
    name: 'role.accountant.name',
    description: 'role.accountant.desc',
  },
  {
    slug: 'read-only',
    name: 'role.read_only.name',
    description: 'role.read_only.desc',
  },
];
const SUBJECT = 'Preferences';
const SPLIT_ABILITIES = ['manage-closing-date', 'manage-accounting-settings'];

export async function up(knex: Knex): Promise<void> {
  const roles = await knex('roles').select('id', 'slug');

  // A company being created has no roles yet: the core seed adds them all,
  // with fixed ids.
  if (roles.length > 0) {
    const slugs = new Set(roles.map((role) => role.slug));
    for (const role of ROLES) {
      if (!slugs.has(role.slug)) {
        await knex('roles').insert({ ...role, predefined: true });
      }
    }
  }

  // Whoever could change all the settings keeps every part of them.
  const holders = await knex('role_permissions')
    .where({ subject: SUBJECT, ability: 'Mutate', value: true })
    .distinct('role_id as roleId');
  for (const { roleId } of holders) {
    const rows = await knex('role_permissions')
      .where({ role_id: roleId, subject: SUBJECT })
      .select('ability');
    const present = new Set(rows.map((row) => row.ability));
    for (const ability of SPLIT_ABILITIES) {
      if (!present.has(ability)) {
        await knex('role_permissions').insert({
          role_id: roleId,
          subject: SUBJECT,
          ability,
          value: true,
        });
      }
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex('role_permissions')
    .where('subject', SUBJECT)
    .whereIn('ability', SPLIT_ABILITIES)
    .del();
  // A role that is still assigned stays: without its definition it grants
  // nothing, and the member keeps a role to be changed from.
  const used = await knex('users').whereNotNull('role_id').select('role_id');
  const usedIds = used.map((row) => row.roleId ?? row.role_id);
  await knex('roles')
    .whereIn(
      'slug',
      ROLES.map((role) => role.slug),
    )
    .whereNotIn('id', usedIds)
    .del();
}
