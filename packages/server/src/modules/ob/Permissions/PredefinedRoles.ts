/**
 * Evenbooks: the built-in Accountant and Read-only roles.
 *
 * The tenant database only holds the role rows (see the seed and
 * `20261231130000_ob_accountant_read_only_roles`); what they may do is defined
 * here, as for the Admin role, so every company follows a change at once.
 * A permission that is not listed is refused. PredefinedRoles.spec.ts fails
 * when a new permission is neither listed here nor withheld on purpose.
 */
import type { RolePermission } from '@/modules/Roles/models/RolePermission.model';
import { AbilitySubject, RoleAction } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';

export const ACCOUNTANT_ROLE_SLUG = 'accountant';
export const READ_ONLY_ROLE_SLUG = 'read-only';

type PermissionMap = Record<string, readonly string[]>;

const CRUD = ['View', 'Create', 'Edit', 'Delete'] as const;
const VIEW = ['View'] as const;
const ALL_REPORTS: string[] = Object.values(ReportsAction);

const ACCOUNTANT: PermissionMap = {
  [AbilitySubject.Account]: [...CRUD, 'TransactionsLocking'],
  [AbilitySubject.ManualJournal]: CRUD,
  [AbilitySubject.RecurringJournal]: CRUD,
  [AbilitySubject.Budget]: CRUD,
  [AbilitySubject.Cashflow]: [...CRUD, 'Reconcile', 'UndoReconciliation'],
  [AbilitySubject.BankRule]: CRUD,
  [AbilitySubject.TaxRate]: CRUD,
  [AbilitySubject.Item]: CRUD,
  [AbilitySubject.InventoryAdjustment]: CRUD,
  [AbilitySubject.Warehouse]: CRUD,
  [AbilitySubject.Customer]: CRUD,
  [AbilitySubject.Vendor]: [...CRUD, 'Export1099TaxIds'],
  [AbilitySubject.SaleEstimate]: [...CRUD, 'NotifyBySms'],
  [AbilitySubject.SaleInvoice]: [...CRUD, 'Writeoff', 'NotifyBySms'],
  [AbilitySubject.RecurringInvoice]: CRUD,
  [AbilitySubject.SaleReceipt]: [...CRUD, 'NotifyBySms'],
  [AbilitySubject.CreditNote]: [...CRUD, 'Refund'],
  [AbilitySubject.PaymentReceive]: [...CRUD, 'NotifyBySms'],
  [AbilitySubject.Bill]: [...CRUD, 'Approve'],
  [AbilitySubject.VendorCredit]: [...CRUD, 'Refund'],
  [AbilitySubject.PaymentMade]: CRUD,
  [AbilitySubject.Expense]: CRUD,
  [AbilitySubject.Project]: [...CRUD, 'view-costs'],
  TimeActivity: CRUD,
  Employee: ['manage-employees'],
  Mileage: ['View', 'Manage'],
  [AbilitySubject.Attachment]: CRUD,
  [AbilitySubject.Report]: [
    ...ALL_REPORTS,
    'manage-saved-reports',
    'schedule-reports',
  ],
  [AbilitySubject.AuditLog]: VIEW,
  [AbilitySubject.Preferences]: [
    PreferencesAction.ManageClosingDate,
    PreferencesAction.ManageAccountingSettings,
    'manage-custom-fields',
  ],
  // Sees who has which role; changing users and roles needs an Admin.
  [AbilitySubject.Role]: [RoleAction.View],
};

const READ_ONLY: PermissionMap = {
  [AbilitySubject.Account]: VIEW,
  [AbilitySubject.ManualJournal]: VIEW,
  [AbilitySubject.RecurringJournal]: VIEW,
  [AbilitySubject.Budget]: VIEW,
  [AbilitySubject.Cashflow]: VIEW,
  [AbilitySubject.BankRule]: VIEW,
  [AbilitySubject.TaxRate]: VIEW,
  [AbilitySubject.Item]: VIEW,
  [AbilitySubject.InventoryAdjustment]: VIEW,
  [AbilitySubject.Warehouse]: VIEW,
  [AbilitySubject.Customer]: VIEW,
  [AbilitySubject.Vendor]: VIEW,
  [AbilitySubject.SaleEstimate]: VIEW,
  [AbilitySubject.SaleInvoice]: VIEW,
  [AbilitySubject.RecurringInvoice]: VIEW,
  [AbilitySubject.SaleReceipt]: VIEW,
  [AbilitySubject.CreditNote]: VIEW,
  [AbilitySubject.PaymentReceive]: VIEW,
  [AbilitySubject.Bill]: VIEW,
  [AbilitySubject.VendorCredit]: VIEW,
  [AbilitySubject.PaymentMade]: VIEW,
  [AbilitySubject.Expense]: VIEW,
  [AbilitySubject.Project]: ['View', 'view-costs'],
  TimeActivity: VIEW,
  Mileage: VIEW,
  [AbilitySubject.Attachment]: VIEW,
  [AbilitySubject.Report]: ALL_REPORTS,
  [AbilitySubject.AuditLog]: VIEW,
  [AbilitySubject.Role]: [RoleAction.View],
};

const PREDEFINED_ROLE_PERMISSIONS = new Map<string, PermissionMap>([
  [ACCOUNTANT_ROLE_SLUG, ACCOUNTANT],
  [READ_ONLY_ROLE_SLUG, READ_ONLY],
]);

export type EffectivePermission = Pick<
  RolePermission,
  'subject' | 'ability' | 'value'
>;

/**
 * The permissions a role has: from the definitions above for the Accountant
 * and Read-only roles, else the rows stored with the role. Custom roles have
 * no slug, so a custom role with the same name keeps its own rows.
 */
export function effectiveRolePermissions(role: {
  slug?: string | null;
  permissions?: EffectivePermission[];
}): EffectivePermission[] {
  const map = role.slug ? PREDEFINED_ROLE_PERMISSIONS.get(role.slug) : null;
  if (!map) return role.permissions ?? [];

  return Object.entries(map).flatMap(([subject, abilities]) =>
    abilities.map((ability) => ({ subject, ability, value: true })),
  );
}
