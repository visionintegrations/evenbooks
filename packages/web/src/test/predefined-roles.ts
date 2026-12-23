/**
 * The engine's built-in roles' permission sets, read from the server source so tests can't drift from
 * what the engine grants.
 */
import ts from 'typescript';
import type { Ability } from '@/lib/permissions';
import roleTypes from '../../../server/src/modules/Roles/Roles.types.ts?raw';
import settingsTypes from '../../../server/src/modules/Settings/Settings.types.ts?raw';
import reportTypes from '../../../server/src/modules/FinancialStatements/types/Report.types.ts?raw';
import predefined from '../../../server/src/modules/ob/Permissions/PredefinedRoles.ts?raw';
import staffSeed from '../../../server/src/database/tenant/seeds/core/20210812121909_seed_roles_permissions.ts?raw';

type Exports = Record<string, unknown>;

function load(source: string, deps: Exports = {}): Exports {
  const exports: Exports = {};
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  // Only the enums are needed; every other import is left empty.
  new Function('exports', 'require', outputText)(exports, () => deps);
  return exports;
}

const engine = load(predefined, {
  ...load(roleTypes),
  ...load(settingsTypes),
  ...load(reportTypes),
}) as {
  effectiveRolePermissions(role: { slug: string }): { subject: string; ability: string }[];
};

/** The abilities the engine's boot endpoint returns for a predefined role. */
export const roleAbilities = (slug: 'accountant' | 'read-only'): Ability[] =>
  engine.effectiveRolePermissions({ slug }).map((p) => ({ subject: p.subject, action: p.ability }));

/** The boot endpoint's abilities for Admin (CASL "manage all"). */
export const adminAbilities = (): Ability[] => [{ subject: 'all', action: 'manage' }];

/** The abilities the engine seeds for the Staff role. */
export async function staffAbilities(): Promise<Ability[]> {
  const Seed = load(staffSeed, { TenantSeeder: class {} }).default as new () => {
    up(knex: unknown): Promise<unknown>;
  };
  let rows: { subject: string; ability: string }[] = [];
  await new Seed().up(() => ({ insert: (inserted: typeof rows) => (rows = inserted) }));
  return rows.map((r) => ({ subject: r.subject, action: r.ability }));
}
