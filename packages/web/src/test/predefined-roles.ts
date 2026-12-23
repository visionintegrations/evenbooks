/**
 * The engine's Accountant and Read-only permission sets, read from the server source so tests can't drift from
 * what the engine grants.
 */
import ts from 'typescript';
import type { Ability } from '@/lib/permissions';
import roleTypes from '../../../server/src/modules/Roles/Roles.types.ts?raw';
import settingsTypes from '../../../server/src/modules/Settings/Settings.types.ts?raw';
import reportTypes from '../../../server/src/modules/FinancialStatements/types/Report.types.ts?raw';
import predefined from '../../../server/src/modules/ob/Permissions/PredefinedRoles.ts?raw';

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
