import { Ability } from '@casl/ability';
import { SettingsOptions } from '@/constants/metable-options';
import { SettingsController } from '@/modules/Settings/Settings.controller';
import { getAbilityForRole } from '@/modules/Roles/TenantAbilities';
import {
  ACCOUNTING_SETTING_GROUPS,
  assertCanSaveSettings,
  isSecretSetting,
  settingPermission,
  withoutSettingSecrets,
} from './SettingsPermissions';

const accountant = getAbilityForRole({ slug: 'accountant' });
const readOnly = getAbilityForRole({ slug: 'read-only' });
const admin = new Ability([{ action: 'manage', subject: 'all' }] as any);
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
      ]),
    ).not.toThrow();
  });

  it('refuses the transaction locks to everyone, however the group is written', () => {
    for (const group of [
      'transactions-locking',
      ['transactions-locking'],
      [['transactions-locking']],
      '["transactions-locking"]',
    ]) {
      for (const ability of [admin, accountant, readOnly]) {
        expect(() =>
          assertCanSaveSettings(ability, [
            invoice,
            { group, key: 'all.active', value: false },
          ]),
        ).toThrow('/transactions-locking');
      }
    }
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
    expect(() =>
      assertCanSaveSettings(admin, [invoice, company]),
    ).not.toThrow();
  });
});

describe('settings secrets', () => {
  const token = {
    group: 'sms-integration',
    key: 'twilio_auth_token',
    value: 'test-token',
  };
  const configured = (value: boolean) => ({
    group: 'sms-integration',
    key: 'twilio_auth_token_configured',
    value,
  });
  const mutate = new Ability([
    { action: 'Mutate', subject: 'Preferences' },
  ] as any);

  it('never returns a secret to a role that cannot change the settings', () => {
    const others = ['stripe_secret_key', 'smtp_password', 'apiKey'].map(
      (key) => ({ group: 'other', key, value: 'test-token' }),
    );
    for (const ability of [accountant, readOnly, undefined]) {
      expect(
        withoutSettingSecrets(ability, [invoice, token, ...others]),
      ).toEqual([invoice, configured(true)]);
    }
  });

  it('returns it to whoever may change it', () => {
    for (const ability of [admin, mutate]) {
      expect(withoutSettingSecrets(ability, [token])).toEqual([
        token,
        configured(true),
      ]);
    }
  });

  it('says when there is none', () => {
    expect(withoutSettingSecrets(readOnly, [])).toEqual([configured(false)]);
    expect(withoutSettingSecrets(readOnly, [{ ...token, value: '' }])).toEqual([
      configured(false),
    ]);
  });

  it('the defined settings hold no other secret', () => {
    const secrets = Object.entries(SettingsOptions).flatMap(([group, keys]) =>
      Object.keys(keys)
        .filter(isSecretSetting)
        .map((key) => `${group}.${key}`),
    );
    expect(secrets).toEqual(['sms-integration.twilio_auth_token']);
  });

  it('the settings route leaves it out', async () => {
    const service = { getSettings: async () => [invoice, token] };
    const controller = new SettingsController(service as any, {} as any);
    for (const ability of [accountant, readOnly]) {
      const body = await controller.getSettings({ ability });
      expect(JSON.stringify(body)).not.toContain('test-token');
    }
  });
});
