/**
 * Evenbooks M8 (create another company): the rules for who may add a company
 * and which requests the workspace routes accept. Pure functions, unit tested
 * in Companies.rules.spec.ts. See docs/evenbooks/design/m8-create-company.md.
 */

export const OB_COMPANIES_ERRORS = {
  EMAIL_NOT_CONFIRMED: 'EMAIL_NOT_CONFIRMED',
  COMPANY_LIMIT_REACHED: 'COMPANY_LIMIT_REACHED',
  COMPANY_BUILD_IN_PROGRESS: 'COMPANY_BUILD_IN_PROGRESS',
  COMPANY_CREATE_BUSY: 'COMPANY_CREATE_BUSY',
  SIGNED_IN_SESSION_REQUIRED: 'SIGNED_IN_SESSION_REQUIRED',
} as const;

export type CompanyCreationRefusal =
  | typeof OB_COMPANIES_ERRORS.EMAIL_NOT_CONFIRMED
  | typeof OB_COMPANIES_ERRORS.COMPANY_LIMIT_REACHED
  | typeof OB_COMPANIES_ERRORS.COMPANY_BUILD_IN_PROGRESS;

export const COMPANY_CREATION_MESSAGES: Record<CompanyCreationRefusal, string> =
  {
    EMAIL_NOT_CONFIRMED: 'Confirm your email address before adding a company.',
    COMPANY_LIMIT_REACHED:
      'You already own the most companies one sign-in can own on this server.',
    COMPANY_BUILD_IN_PROGRESS:
      'Another of your companies is still being set up. Wait for it to finish.',
  };

export const COMPANY_CREATE_BUSY_MESSAGE =
  'A company is already being added for this account. Try again in a moment.';

/** The engine controller that serves every `/workspaces` route. */
export const WORKSPACES_CONTROLLER = 'WorkspacesController';
/** Its handler for `POST /workspaces`, the only route the creation rules apply to. */
export const CREATE_WORKSPACE_HANDLER = 'createWorkspace';

export const DEFAULT_MAX_COMPANIES_PER_USER = 25;

/**
 * Reads `EVENBOOKS_MAX_COMPANIES_PER_USER`: a whole number of companies one
 * user may own; `0` means no limit. Empty or invalid values use the default.
 */
export function maxCompaniesPerUser(
  raw: string | undefined = process.env.EVENBOOKS_MAX_COMPANIES_PER_USER,
): number {
  const text = (raw ?? '').trim();
  if (!/^\d+$/.test(text)) {
    return DEFAULT_MAX_COMPANIES_PER_USER;
  }
  return Number(text);
}

export interface OwnedCompanyRow {
  organizationId?: string | null;
  isDeleting?: boolean | number | null;
  builtAt?: string | Date | null;
  buildJobId?: string | null;
}

/**
 * Counts the companies a user owns (those being deleted are not counted) and
 * how many of them are still being built. A company is being built when the
 * build has started (`buildJobId`) or its build job is still queued
 * (`queuedOrganizationIds`, from the build queue).
 */
export function summarizeOwnedCompanies(
  rows: OwnedCompanyRow[],
  queuedOrganizationIds: string[] = [],
): { ownedCount: number; buildingCount: number } {
  const queued = new Set(queuedOrganizationIds);
  const kept = rows.filter((row) => !row.isDeleting);
  const building = kept.filter(
    (row) =>
      !row.builtAt &&
      (!!row.buildJobId ||
        (!!row.organizationId && queued.has(row.organizationId))),
  );
  return { ownedCount: kept.length, buildingCount: building.length };
}

/**
 * Why the user may not add a company right now, or `null` when they may.
 * `limit` 0 means no limit.
 */
export function companyCreationRefusal(
  user: { verified?: boolean | number | null } | null | undefined,
  ownedCount: number,
  buildingCount: number,
  limit: number,
): CompanyCreationRefusal | null {
  if (!user?.verified) {
    return OB_COMPANIES_ERRORS.EMAIL_NOT_CONFIRMED;
  }
  if (limit > 0 && ownedCount >= limit) {
    return OB_COMPANIES_ERRORS.COMPANY_LIMIT_REACHED;
  }
  if (buildingCount > 0) {
    return OB_COMPANIES_ERRORS.COMPANY_BUILD_IN_PROGRESS;
  }
  return null;
}

/** True for every route of the engine's workspaces controller. */
export function isWorkspacesRoute(controllerName: string | undefined): boolean {
  return controllerName === WORKSPACES_CONTROLLER;
}

/** True only for `POST /workspaces` (create a company). */
export function isCreateCompanyRoute(
  controllerName: string | undefined,
  handlerName: string | undefined,
  method: string | undefined,
): boolean {
  return (
    isWorkspacesRoute(controllerName) &&
    handlerName === CREATE_WORKSPACE_HANDLER &&
    (method ?? '').toUpperCase() === 'POST'
  );
}
