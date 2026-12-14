/**
 * Evenbooks: maps the import/export resource names to role permission
 * subjects, so `/import` and `/export` follow the same permissions as the
 * screens of that resource.
 */
import { ForbiddenException } from '@nestjs/common';
import type { Ability } from '@casl/ability';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { sanitizeResourceName } from '@/modules/Import/_utils';

/** Resource name (singular, PascalCase as the registries use) -> subject. */
export const RESOURCE_PERMISSION_SUBJECTS: Record<string, AbilitySubject> = {
  Account: AbilitySubject.Account,
  Bill: AbilitySubject.Bill,
  BillPayment: AbilitySubject.PaymentMade,
  CreditNote: AbilitySubject.CreditNote,
  Customer: AbilitySubject.Customer,
  Expense: AbilitySubject.Expense,
  Item: AbilitySubject.Item,
  ItemCategory: AbilitySubject.Item,
  ManualJournal: AbilitySubject.ManualJournal,
  PaymentReceived: AbilitySubject.PaymentReceive,
  PaymentReceive: AbilitySubject.PaymentReceive,
  SaleEstimate: AbilitySubject.SaleEstimate,
  SaleInvoice: AbilitySubject.SaleInvoice,
  SaleReceipt: AbilitySubject.SaleReceipt,
  TaxRate: AbilitySubject.TaxRate,
  TaxRateModel: AbilitySubject.TaxRate,
  UncategorizedBankTransaction: AbilitySubject.Cashflow,
  Vendor: AbilitySubject.Vendor,
  VendorCredit: AbilitySubject.VendorCredit,
};

/** The permission subject of an import/export resource name, or null when unknown. */
export function resourcePermissionSubject(
  resource: string | undefined | null,
): AbilitySubject | null {
  if (!resource || typeof resource !== 'string') return null;
  return RESOURCE_PERMISSION_SUBJECTS[sanitizeResourceName(resource)] ?? null;
}

/** True when the ability is the administrator's (`manage all`). */
export function canManageAll(ability: Ability | undefined): boolean {
  return !!ability && ability.can('manage', 'all');
}

/**
 * Throws 403 unless `ability` may `action` the subject of `resource`.
 * A resource without a mapped subject needs the administrator role.
 */
export function assertResourceAbility(
  ability: Ability | undefined,
  action: 'View' | 'Create',
  resource: string | undefined | null,
): void {
  if (canManageAll(ability)) return;
  const subject = resourcePermissionSubject(resource);
  if (!ability || !subject || !ability.can(action, subject)) {
    throw new ForbiddenException(
      `You do not have permission to ${action.toLowerCase()} ${resource ?? 'this resource'}.`,
    );
  }
}
