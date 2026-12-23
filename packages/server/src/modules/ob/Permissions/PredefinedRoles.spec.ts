/**
 * Evenbooks: what the built-in Accountant and Read-only roles may call,
 * checked against every controller route.
 */
import { AbilitySchema } from '@/modules/Roles/AbilitySchema';
import { getAbilityForRole } from '@/modules/Roles/TenantAbilities';
import { RoleTransformer } from '@/modules/Roles/queries/RoleTransformer';
import { effectiveRolePermissions } from './PredefinedRoles';
import { collectRoutes, RouteInfo } from './RouteInventory';

const accountant = getAbilityForRole({ slug: 'accountant' });
const readOnly = getAbilityForRole({ slug: 'read-only' });
const routes = collectRoutes();

const isRead = (route: RouteInfo) => route.key.startsWith('GET ');
const refused = (ability: typeof accountant, route: RouteInfo) =>
  route.permissions.filter((p) => !ability.can(p.ability, p.subject));
const name = (p: { ability: string; subject: string }) =>
  `${p.subject}:${p.ability}`;
const schemaPermissions = AbilitySchema.flatMap((s) =>
  [...(s.abilities ?? []), ...(s.extraAbilities ?? [])].map((a) => ({
    subject: s.subject as string,
    ability: a.key,
  })),
);
const routePermissions = routes.flatMap((r) => r.permissions);
const distinct = (values: string[]) => [...new Set(values)].sort();

/**
 * Changing routes without a declared permission that a read-only member can
 * reach, each reviewed. A new route of this kind fails the test below.
 */
const REVIEWED_FOR_READ_ONLY: Record<string, string[]> = {
  'Own sign-in, password, sessions and notifications': [
    'POST /auth/signup/verify/resend',
    'POST /auth/two-factor/setup',
    'POST /auth/two-factor/setup/confirm',
    'POST /auth/two-factor/recovery-codes',
    'POST /auth/two-factor/disable',
    'POST /auth/two-factor/webauthn/reauth/google/start',
    'POST /auth/two-factor/webauthn/register/reauth/start',
    'POST /auth/two-factor/webauthn/register/start',
    'POST /auth/two-factor/webauthn/register/confirm',
    'PATCH /auth/two-factor/webauthn/:id',
    'POST /auth/two-factor/webauthn/:id/delete/start',
    'POST /auth/two-factor/webauthn/:id/delete',
    'POST /auth/two-factor/webauthn/recovery-codes/start',
    'POST /auth/two-factor/webauthn/recovery-codes/confirm',
    'POST /ob/auth/password',
    'POST /ob/auth/sessions/revoke',
    'POST /notifications/:id/read',
    'POST /notifications/read-all',
    'POST /notifications/:id/delete',
  ],
  'Own list of companies: the service requires the owner of that company': [
    'POST /workspaces',
    'DELETE /workspaces/:organizationId',
    'PUT /workspaces/:organizationId/inactivate',
    'PUT /workspaces/:organizationId/activate',
    'PUT /workspaces/default',
    'POST /invite/join/:token',
  ],
  'Refused once the company is set up': ['POST /organization/build'],
  'Operator only (SystemAdminGuard)': [
    'PUT /ob/system/company-creation',
    'PUT /ob/system/app-name',
    'PUT /ob/system/companies/:id/suspend',
    'PUT /ob/system/companies/:id/reactivate',
    'POST /ob/system/feedback/:id/resend',
    'POST /ob/system/mail/test',
  ],
  'Own feedback and own assistant conversations; the tools only read': [
    'POST /ob/feedback',
    'POST /ai/chat',
    'POST /ai/conversations',
    'PATCH /ai/conversations/:id/messages/:messageId/feedback',
    'DELETE /ai/conversations/:id',
  ],
  'Only reads: a report query, a preview or a rule test': [
    'POST /ob/reports/custom/validate',
    'POST /ob/reports/custom/run',
    'POST /ob/form-styles/preview',
    'POST /ob/bank-rules/test',
  ],
  'The handler checks a Create, Edit or Delete permission': [
    'PUT /settings',
    'PATCH /contacts/:id/activate',
    'PATCH /contacts/:id/inactivate',
    'POST /import/file',
    'POST /import/:import_id/mapping',
    'POST /import/:import_id/import',
    'PUT /ob/custom-field-values/:entityType/:entityId',
    'PUT /integrations/external-ids',
    'DELETE /integrations/external-ids/:id',
    'POST /ob/migration/qbo/:resource/dry-run',
    'POST /ob/migration/qbo/:resource/commit',
    'POST /ob/recurring-transactions',
    'PUT /ob/recurring-transactions/:id',
    'DELETE /ob/recurring-transactions/:id',
    'POST /ob/recurring-transactions/:id/pause',
    'POST /ob/recurring-transactions/:id/resume',
    'POST /ob/recurring-transactions/:id/use',
    'POST /ob/recurring-transactions/:id/run',
    'PUT /ob/payment-details/:type/:id',
    'POST /ob/tie-out/runs',
    'PUT /ob/tie-out/runs/:id/mappings',
    'DELETE /ob/tie-out/runs/:id',
  ],
};

describe('Predefined roles', () => {
  it('no route declares a permission without the guard that checks it', () => {
    expect(
      routes
        .filter((r) => r.permissions.length && !r.permissionGuard)
        .map((r) => r.key),
    ).toEqual([]);
  });

  describe('Accountant', () => {
    it('has every permission except the ones withheld on purpose', () => {
      const withheld = [...schemaPermissions, ...routePermissions]
        .filter((p) => !accountant.can(p.ability, p.subject))
        .map(name);
      expect(distinct(withheld)).toEqual([
        'Preferences:Mutate',
        'Role:Create',
        'Role:Delete',
        'Role:Edit',
        'Webhook:Create',
        'Webhook:Delete',
        'Webhook:Edit',
        'Webhook:View',
        'all:manage',
      ]);
    });

    it('may change the closing date but not the company', () => {
      const can = (key: string) =>
        refused(accountant, routes.find((r) => r.key === key)!).length === 0;
      expect(can('PUT /closing-date')).toBe(true);
      expect(can('DELETE /closing-date')).toBe(true);
      expect(can('PUT /transactions-locking/lock')).toBe(true);
      expect(can('PUT /organization')).toBe(false);
    });

    it('is not an administrator', () => {
      expect(accountant.can('manage', 'all')).toBe(false);
    });
  });

  describe('Read-only', () => {
    it('reaches no changing route apart from the reviewed ones', () => {
      const reachable = routes
        .filter((r) => !isRead(r) && !r.isPublic && !r.adminGuard)
        .filter((r) => refused(readOnly, r).length === 0)
        .map((r) => r.key);
      expect(distinct(reachable)).toEqual(
        distinct(Object.values(REVIEWED_FOR_READ_ONLY).flat()),
      );
    });

    it('may read everything except the reviewed exceptions', () => {
      const missing = routes
        .filter((r) => isRead(r) && refused(readOnly, r).length > 0)
        .flatMap((r) => refused(readOnly, r).map(name));
      expect(distinct(missing)).toEqual([
        // Setting up an online payment account.
        'Preferences:Mutate',
        // Schedules belong to the member who manages them.
        'Report:schedule-reports',
        // Creates the customer link when there is none.
        'SaleEstimate:Edit',
        // Hold addresses and secrets of other systems.
        'Webhook:View',
        'all:manage',
      ]);
    });

    it('holds only viewing permissions', () => {
      const changing = effectiveRolePermissions({ slug: 'read-only' })
        .map((p) => p.ability)
        .filter((a) => !/^(View|view-costs|read-[a-z-]+)$/.test(a));
      expect(changing).toEqual([]);
    });
  });

  describe('effectiveRolePermissions', () => {
    const rows = [{ subject: 'Item', ability: 'View', value: true }];

    it('leaves Staff and custom roles with their own rows', () => {
      expect(
        effectiveRolePermissions({ slug: 'staff', permissions: rows }),
      ).toBe(rows);
      const custom = { name: 'Accountant', slug: null, permissions: rows };
      expect(effectiveRolePermissions(custom)).toBe(rows);
      expect(getAbilityForRole(custom).can('View', 'Bill')).toBe(false);
    });

    it('does not read a slug as an object member', () => {
      expect(effectiveRolePermissions({ slug: 'constructor' })).toEqual([]);
    });

    it('is what the role list returns', () => {
      const permissions = new RoleTransformer().permissions({
        slug: 'accountant',
        permissions: [],
      });
      expect(permissions).toContainEqual({
        subject: 'Preferences',
        ability: 'manage-closing-date',
        value: true,
      });
    });
  });
});
