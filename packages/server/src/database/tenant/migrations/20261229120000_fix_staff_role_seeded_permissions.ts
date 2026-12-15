import { Knex } from 'knex';

// The core roles seed used to store the Staff role permissions with lowercase
// abilities and no `value`, so none of them took effect. This applies the
// seeded abilities as intended: the same subjects and actions, nothing more.
const SEEDED_SUBJECTS = [
  'SaleInvoice',
  'SaleEstimate',
  'SaleReceipt',
  'PaymentReceive',
  'Bill',
  'PaymentMade',
  'RecurringInvoice',
  'RecurringJournal',
];
const SEEDED_ABILITIES: Record<string, string> = {
  create: 'Create',
  delete: 'Delete',
  view: 'View',
  edit: 'Edit',
};

interface PermissionRow {
  id: number;
  subject: string;
  ability: string;
  value: boolean | null;
}

/**
 * Works out which staff permission rows to repair. Only rows written by the
 * earlier seed (lowercase seeded ability, no value) are touched. When a
 * canonical row already exists for the same subject and ability, the seeded
 * row is removed instead, so the role editor does not show a duplicate.
 */
export function planStaffPermissionFixes(rows: PermissionRow[]) {
  const updates: { id: number; ability: string }[] = [];
  const deletes: number[] = [];
  const existing = new Set(rows.map((row) => `${row.subject}:${row.ability}`));

  for (const row of rows) {
    const ability = SEEDED_ABILITIES[row.ability];

    if (
      !ability ||
      row.value !== null ||
      !SEEDED_SUBJECTS.includes(row.subject)
    ) {
      continue;
    }
    if (existing.has(`${row.subject}:${ability}`)) {
      deletes.push(row.id);
    } else {
      existing.add(`${row.subject}:${ability}`);
      updates.push({ id: row.id, ability });
    }
  }
  return { updates, deletes };
}

export async function up(knex: Knex): Promise<void> {
  const staffRoles = await knex('roles').where('slug', 'staff').select('id');

  for (const role of staffRoles) {
    const rows = await knex('role_permissions')
      .where('role_id', role.id)
      .select('id', 'subject', 'ability', 'value');
    const { updates, deletes } = planStaffPermissionFixes(rows);

    for (const { id, ability } of updates) {
      await knex('role_permissions')
        .where('id', id)
        .update({ ability, value: true });
    }
    if (deletes.length > 0) {
      await knex('role_permissions').whereIn('id', deletes).del();
    }
  }
}

// Data repair only: the earlier rows granted nothing, so there is nothing to
// restore on rollback.
export async function down(): Promise<void> {}
