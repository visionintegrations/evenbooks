/**
 * Evenbooks: which permission each option of `PUT /settings` needs. The one
 * route stores numbering and account preferences, company details, the text
 * message provider and more, so the group decides. The transaction locks are
 * refused: their own routes record each change in the audit log. Also decides
 * who sees the secrets in `GET /settings`.
 */
import { ForbiddenException } from '@nestjs/common';
import type { Ability } from '@casl/ability';
import { toPath } from 'lodash';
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
  if (
    (typeof group === 'string' && ACCOUNTING_SETTING_GROUPS.includes(group)) ||
    (group === 'organization' && key === 'accounting_basis')
  ) {
    return PreferencesAction.ManageAccountingSettings;
  }
  return PreferencesAction.Mutate;
}

/** The settings store resolves the group as a lodash path, so compare that. */
const isLockingOption = (option: { group?: unknown } | null) =>
  toPath(option?.group).includes('transactions-locking');

/** Throws 403 unless `ability` may save every one of the options. */
export function assertCanSaveSettings(
  ability: Ability | undefined,
  options: unknown,
): void {
  if (Array.isArray(options) && options.some(isLockingOption)) {
    throw new ForbiddenException(
      'Change the transaction locks through /closing-date or /transactions-locking.',
    );
  }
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

/** By name, so a secret added later is left out without a change here. */
export const isSecretSetting = (key: string): boolean =>
  /secret|token|password|passphrase|credential|private|api_?key/i.test(key);

interface SettingRow {
  group?: string;
  key: string;
  value?: unknown;
}

/**
 * The settings `ability` may read: secrets only with Preferences/Mutate. For
 * everyone, a flag says whether the text message token is stored.
 */
export function withoutSettingSecrets(
  ability: Ability | undefined,
  settings: SettingRow[],
): SettingRow[] {
  const group = 'sms-integration';
  const key = 'twilio_auth_token';
  const configured = settings.some(
    (row) => row.group === group && row.key === key && !!row.value,
  );
  const visible = ability?.can(
    PreferencesAction.Mutate,
    AbilitySubject.Preferences,
  )
    ? settings
    : settings.filter(
        (row) =>
          !isSecretSetting(row.key) || row.key === 'is_env_credentials_active',
      );
  return [...visible, { group, key: `${key}_configured`, value: configured }];
}
