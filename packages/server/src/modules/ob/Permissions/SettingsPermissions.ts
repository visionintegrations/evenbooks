/**
 * Evenbooks: which permission each option of `PUT /settings` needs. The one
 * route stores numbering and account preferences, company details, the text
 * message provider and the transaction locks, so the group decides.
 */
import { ForbiddenException } from '@nestjs/common';
import type { Ability } from '@casl/ability';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';

/** Groups that hold document numbering, default accounts and the like. */
export const ACCOUNTING_SETTING_GROUPS = [
  'accounts',
  'bill_payments',
  'bills',
  'budgets',
  'cashflow',
  'cashflow_transactions',
  'credit_note',
  'customers',
  'expenses',
  'homepage',
  'inventory',
  'item_categories',
  'items',
  'manual_journals',
  'payment_receives',
  'sales_estimates',
  'sales_invoices',
  'sales_receipts',
  'vendor_credit',
  'vendors',
  'warehouse_transfers',
];

/** The permission needed to save one option; anything unlisted needs Mutate. */
export function settingPermission(option: {
  group?: unknown;
  key?: unknown;
}): PreferencesAction {
  const { group, key } = option ?? {};
  if (group === 'transactions-locking') {
    return PreferencesAction.ManageClosingDate;
  }
  if (
    (typeof group === 'string' && ACCOUNTING_SETTING_GROUPS.includes(group)) ||
    (group === 'organization' && key === 'accounting_basis')
  ) {
    return PreferencesAction.ManageAccountingSettings;
  }
  return PreferencesAction.Mutate;
}

/** Throws 403 unless `ability` may save every one of the options. */
export function assertCanSaveSettings(
  ability: Ability | undefined,
  options: unknown,
): void {
  const needed =
    Array.isArray(options) && options.length > 0
      ? options.map(settingPermission)
      : [PreferencesAction.Mutate];
  for (const action of new Set(needed)) {
    if (!ability?.can(action, AbilitySubject.Preferences)) {
      throw new ForbiddenException(
        `You do not have permission to ${action} ${AbilitySubject.Preferences}`,
      );
    }
  }
}
