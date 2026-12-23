import { TenantSeeder } from '@/libs/migration-seed/TenantSeeder';

export default class SeedRolesAndPermissions extends TenantSeeder {
  /**
   * Seeds roles and associated permissiojns.
   * @param knex
   * @returns
   */
  async up(knex) {
    return knex('roles').insert([
      {
        id: 1,
        name: 'role.admin.name',
        predefined: true,
        slug: 'admin',
        description: 'role.admin.desc',
      },
      {
        id: 2,
        name: 'role.staff.name',
        predefined: true,
        slug: 'staff',
        description: 'role.staff.desc',
      },
      // Evenbooks: what these two may do is defined in
      // modules/ob/Permissions/PredefinedRoles.ts.
      {
        id: 3,
        name: 'role.accountant.name',
        predefined: true,
        slug: 'accountant',
        description: 'role.accountant.desc',
      },
      {
        id: 4,
        name: 'role.read_only.name',
        predefined: true,
        slug: 'read-only',
        description: 'role.read_only.desc',
      },
    ]);
  }
}
