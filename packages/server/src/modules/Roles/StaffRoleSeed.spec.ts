import SeedRolesAndPermissions from '@/database/tenant/seeds/core/20210812121909_seed_roles_permissions';
import * as fixStaffMigration from '@/database/tenant/migrations/20261229120000_fix_staff_role_seeded_permissions';
import { getAbilityForRole } from './TenantAbilities';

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
const SEEDED_ABILITIES = ['Create', 'Delete', 'View', 'Edit'];

/**
 * Runs the core roles seed against a fake knex and returns the inserted rows.
 */
const runSeed = async () => {
  let inserted: any[] = [];
  const knex: any = jest.fn(() => ({
    insert: (rows: any[]) => {
      inserted = rows;
      return Promise.resolve();
    },
  }));
  await new SeedRolesAndPermissions(knex).up(knex);
  return inserted;
};

const expectSeededAbilitiesOnly = (ability) => {
  for (const subject of SEEDED_SUBJECTS) {
    for (const action of SEEDED_ABILITIES) {
      expect(ability.can(action, subject)).toBe(true);
    }
    // Abilities outside the seed stay refused.
    expect(ability.can('NotifyBySms', subject)).toBe(false);
    expect(ability.can('Approve', subject)).toBe(false);
  }
  // Subjects outside the seed stay refused.
  expect(ability.can('View', 'Item')).toBe(false);
  expect(ability.can('View', 'Account')).toBe(false);
  expect(ability.can('View', 'Role')).toBe(false);
  expect(ability.can('Create', 'ManualJournal')).toBe(false);
  expect(ability.can('manage', 'all')).toBe(false);
};

describe('Seeded Staff role abilities', () => {
  it('grants the staff role exactly the abilities listed in the seed', async () => {
    const rows = await runSeed();
    const permissions = rows.filter((row) => row.roleId === 2);
    const ability = getAbilityForRole({ slug: 'staff', permissions } as any);

    expectSeededAbilitiesOnly(ability);
  });

  it('repairs staff rows stored by the earlier seed', () => {
    const legacyRows = SEEDED_SUBJECTS.flatMap((subject, i) =>
      ['create', 'delete', 'view', 'edit'].map((ability, j) => ({
        id: i * 10 + j,
        subject,
        ability,
        value: null,
      })),
    );
    // A recurring migration already added the canonical row for this one.
    legacyRows.push({
      id: 900,
      subject: 'RecurringInvoice',
      ability: 'View',
      value: true,
    });
    // Rows set through the role editor are left alone.
    legacyRows.push({
      id: 901,
      subject: 'Item',
      ability: 'View',
      value: false,
    });

    const { updates, deletes } =
      fixStaffMigration.planStaffPermissionFixes(legacyRows);

    const byId = new Map(legacyRows.map((row) => [row.id, { ...row }]));
    for (const { id, ability } of updates) {
      Object.assign(byId.get(id), { ability, value: true });
    }
    deletes.forEach((id) => byId.delete(id));

    const permissions = [...byId.values()];
    expect(permissions.some((p) => p.id === 901 && p.value === false)).toBe(
      true,
    );
    expect(
      permissions.filter(
        (p) => p.subject === 'RecurringInvoice' && p.ability === 'View',
      ),
    ).toHaveLength(1);

    const ability = getAbilityForRole({ slug: 'staff', permissions } as any);
    expectSeededAbilitiesOnly(ability);
  });

  it('does not change rows outside the seeded set', () => {
    const { updates, deletes } = fixStaffMigration.planStaffPermissionFixes([
      { id: 1, subject: 'Item', ability: 'view', value: null },
      { id: 2, subject: 'SaleInvoice', ability: 'view', value: false },
      { id: 3, subject: 'SaleInvoice', ability: 'manage', value: null },
    ]);
    expect(updates).toEqual([]);
    expect(deletes).toEqual([]);
  });
});
