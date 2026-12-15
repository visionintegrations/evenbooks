import { TenantSeeder } from '@/libs/migration-seed/TenantSeeder';

export default class SeedRolesAndPermissions extends TenantSeeder {
  /**
   * Seeds roles and associated permissiojns.
   * @param knex
   * @returns
   */
  async up(knex) {
    return knex('role_permissions').insert([
      // Assign sale invoice permissions to staff role.
      { roleId: 2, subject: 'SaleInvoice', ability: 'Create', value: true },
      { roleId: 2, subject: 'SaleInvoice', ability: 'Delete', value: true },
      { roleId: 2, subject: 'SaleInvoice', ability: 'View', value: true },
      { roleId: 2, subject: 'SaleInvoice', ability: 'Edit', value: true },

      // Assign sale estimate permissions to staff role.
      { roleId: 2, subject: 'SaleEstimate', ability: 'Create', value: true },
      { roleId: 2, subject: 'SaleEstimate', ability: 'Delete', value: true },
      { roleId: 2, subject: 'SaleEstimate', ability: 'View', value: true },
      { roleId: 2, subject: 'SaleEstimate', ability: 'Edit', value: true },

      // Assign sale receipt permissions to staff role.
      { roleId: 2, subject: 'SaleReceipt', ability: 'Create', value: true },
      { roleId: 2, subject: 'SaleReceipt', ability: 'Delete', value: true },
      { roleId: 2, subject: 'SaleReceipt', ability: 'View', value: true },
      { roleId: 2, subject: 'SaleReceipt', ability: 'Edit', value: true },

      // Assign payment receive permissions to staff role.
      { roleId: 2, subject: 'PaymentReceive', ability: 'Create', value: true },
      { roleId: 2, subject: 'PaymentReceive', ability: 'Delete', value: true },
      { roleId: 2, subject: 'PaymentReceive', ability: 'View', value: true },
      { roleId: 2, subject: 'PaymentReceive', ability: 'Edit', value: true },

      // Assign bill permissions to staff role.
      { roleId: 2, subject: 'Bill', ability: 'Create', value: true },
      { roleId: 2, subject: 'Bill', ability: 'Delete', value: true },
      { roleId: 2, subject: 'Bill', ability: 'View', value: true },
      { roleId: 2, subject: 'Bill', ability: 'Edit', value: true },

      // Assign payment made permissions to staff role.
      { roleId: 2, subject: 'PaymentMade', ability: 'Create', value: true },
      { roleId: 2, subject: 'PaymentMade', ability: 'Delete', value: true },
      { roleId: 2, subject: 'PaymentMade', ability: 'View', value: true },
      { roleId: 2, subject: 'PaymentMade', ability: 'Edit', value: true },

      // Assign recurring invoice permissions to staff role.
      {
        roleId: 2,
        subject: 'RecurringInvoice',
        ability: 'Create',
        value: true,
      },
      {
        roleId: 2,
        subject: 'RecurringInvoice',
        ability: 'Delete',
        value: true,
      },
      { roleId: 2, subject: 'RecurringInvoice', ability: 'View', value: true },
      { roleId: 2, subject: 'RecurringInvoice', ability: 'Edit', value: true },

      // Assign recurring journal permissions to staff role.
      {
        roleId: 2,
        subject: 'RecurringJournal',
        ability: 'Create',
        value: true,
      },
      {
        roleId: 2,
        subject: 'RecurringJournal',
        ability: 'Delete',
        value: true,
      },
      { roleId: 2, subject: 'RecurringJournal', ability: 'View', value: true },
      { roleId: 2, subject: 'RecurringJournal', ability: 'Edit', value: true },
    ]);
  }
}
