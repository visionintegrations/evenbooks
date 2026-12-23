/**
 * The signed-in user's companies (M8 P9b, G24): `GET /api/workspaces`, a tenant-agnostic route that lists every
 * company the user is a member of. The engine's tenancy guard accepts any of them as `organization-id`, so
 * switching company is only a session change in the web app (`lib/auth/switch-company.ts`).
 */
import type { BuildJobStatus, BuildOrganizationInput, OrganizationStatus } from '@/data/types';
import type { Organization } from '@/mocks/fixtures/company';
import { request } from './http';
import { mapBuildJob, toBuildBody, type RawBuildJob } from './onboarding';

/** One `/api/workspaces` row after camelising (only the fields used here). */
export interface RawWorkspace {
  organizationId: string;
  isReady?: boolean;
  isBuildRunning?: boolean;
  isDeleting?: boolean;
  isActive?: boolean;
  isSuspended?: boolean;
  isAccessDeactivated?: boolean;
  isDefault?: boolean;
  buildJobId?: string | number | null;
  metadata?: { name?: string | null; baseCurrency?: string | null } | null;
}

/**
 * Companies the user can open now: built, not being deleted, active and not suspended. The engine's order is kept.
 * One that deactivated the user stays in the list, marked as not available.
 */
export function mapWorkspaces(rows: RawWorkspace[]): Organization[] {
  return rows
    .filter(
      (w) =>
        w.organizationId &&
        w.isReady &&
        !w.isBuildRunning &&
        !w.isDeleting &&
        w.isActive !== false &&
        !w.isSuspended,
    )
    .map((w) => ({
      id: String(w.organizationId),
      name: w.metadata?.name?.trim() || `Company ${w.organizationId}`,
      baseCurrency: w.metadata?.baseCurrency ?? '',
      ...(w.isAccessDeactivated ? { accessDeactivated: true } : {}),
      ...(w.isDefault ? { isDefault: true } : {}),
    }));
}

export async function listCompanies(): Promise<Organization[]> {
  return mapWorkspaces(await request<RawWorkspace[]>('GET', '/api/workspaces'));
}

/** The company that opens after sign-in (the user's own choice). */
export async function setDefaultWorkspace(organizationId: string): Promise<void> {
  await request('PUT', '/api/workspaces/default', { body: { organizationId } });
}

// --- Add a company (design/m8-create-company.md) -----------------------------------------------------------

export interface CreatedCompany {
  organizationId: string;
  jobId: string;
}

/**
 * Adds a company for the signed-in user (`POST /api/workspaces`, same body as first-time setup). The engine makes
 * the user its owner and queues the build; the open company does not change.
 */
export async function createCompany(input: BuildOrganizationInput): Promise<CreatedCompany> {
  const raw = await request<{ organizationId?: string; jobId?: string | number }>('POST', '/api/workspaces', {
    body: toBuildBody(input),
  });
  return { organizationId: String(raw?.organizationId ?? ''), jobId: String(raw?.jobId ?? '') };
}

/** The build job of a company being added (`GET /api/workspaces/build/{jobId}`; 404 unless it is the user's). */
export async function workspaceBuildStatus(jobId: string): Promise<BuildJobStatus> {
  const raw = await request<RawBuildJob>('GET', '/api/workspaces/build/{buildJobId}', {
    path: { buildJobId: jobId },
  });
  return mapBuildJob(raw, jobId);
}

/** One `/api/workspaces` row as the build poller reads it. A missing row is "not ready, not building". */
export function workspaceToStatus(organizationId: string, row: RawWorkspace | undefined): OrganizationStatus {
  return {
    organizationId,
    name: row?.metadata?.name ?? '',
    isReady: Boolean(row?.isReady),
    isBuildRunning: Boolean(row?.isBuildRunning),
    buildJobId: row?.buildJobId == null || row.buildJobId === '' ? null : String(row.buildJobId),
  };
}

/** Reads one of the user's companies from the list, for `pollBuild` (in place of `organization/current`). */
export function workspaceStatusReader(organizationId: string): () => Promise<OrganizationStatus> {
  return async () => {
    const rows = await request<RawWorkspace[]>('GET', '/api/workspaces');
    return workspaceToStatus(
      organizationId,
      (rows ?? []).find((w) => String(w.organizationId) === organizationId),
    );
  };
}
