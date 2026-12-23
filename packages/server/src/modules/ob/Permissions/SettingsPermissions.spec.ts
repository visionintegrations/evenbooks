import { Ability } from '@casl/ability';
import { SettingsOptions } from '@/constants/metable-options';
import { getAbilityForRole } from '@/modules/Roles/TenantAbilities';
import {
  ACCOUNTING_SETTING_GROUPS,
  assertCanSaveSettings,
  settingPermission,
} from './SettingsPermissions';

const accountant = getAbilityForRole({ slug: 'accountant' });
const readOnly = getAbilityForRole({ slug: 'read-only' });
const invoice = { group: 'sales_invoices', key: 'next_number', value: '7' };
const company = { group: 'organization', key: 'name', value: 'Example' };

describe('settings permissions', () => {
  it('every settings group is accounting or withheld on purpose', () => {
    const other = Object.keys(SettingsOptions).filter(
      (group) => !ACCOUNTING_SETTING_GROUPS.includes(group),
    );
    expect(other.sort()).toEqual([
      'features',
      'organization',
      'sms-integration',
      'sms-notification',
      'transactions-locking',
    ]);
  });

  it('lets an accountant save accounting options', () => {
    expect(() =>
      assertCanSaveSettings(accountant, [
        invoice,
        { group: 'organization', key: 'accounting_basis', value: 'cash' },
        { group: 'transactions-locking', key: 'locking-type', value: 'all' },
      ]),
    ).not.toThrow();
  });

  it('refuses the whole request when one option is a company detail', () => {
    expect(() => assertCanSaveSettings(accountant, [invoice, company])).toThrow(
      'permission',
    );
  });

  it('refuses names that are not plain text, unknown groups and no options', () => {
    for (const option of [
      { group: ['sales_invoices'], key: 'next_number' },
      { group: ['organization'], key: 'accounting_basis' },
      { group: 'nothing', key: 'x' },
      null,
    ]) {
      expect(settingPermission(option as any)).toBe('Mutate');
    }
    expect(() => assertCanSaveSettings(accountant, [])).toThrow();
    expect(() => assertCanSaveSettings(accountant, undefined)).toThrow();
  });

  it('refuses a read-only member and lets an administrator save all', () => {
    expect(() => assertCanSaveSettings(readOnly, [invoice])).toThrow();
    const admin = new Ability([{ action: 'manage', subject: 'all' }] as any);
    expect(() =>
      assertCanSaveSettings(admin, [invoice, company]),
    ).not.toThrow();
  });
});
