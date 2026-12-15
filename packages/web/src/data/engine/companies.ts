/**
 * The signed-in user's companies (M8 P9b, G24): `GET /api/workspaces`, a tenant-agnostic route that lists every
 * company the user is a member of. The engine's tenancy guard accepts any of them as `organization-id`, so
 * switching company is only a session change in the web app (`lib/auth/switch-company.ts`).
 */
import type { Organization } from '@/mocks/fixtures/company';
import { request } from './http';

/** One `/api/workspaces` row after camelising (only the fields used here). */
export interface RawWorkspace {
  organizationId: string;
  isReady?: boolean;
  isBuildRunning?: boolean;
  isDeleting?: boolean;
  isActive?: boolean;
  metadata?: { name?: string | null; baseCurrency?: string | null } | null;
}

/** Companies the user can open now: built, not being deleted and active. The engine's order is kept. */
export function mapWorkspaces(rows: RawWorkspace[]): Organization[] {
  return rows
    .filter(
      (w) => w.organizationId && w.isReady && !w.isBuildRunning && !w.isDeleting && w.isActive !== false,
    )
    .map((w) => ({
      id: String(w.organizationId),
      name: w.metadata?.name?.trim() || `Company ${w.organizationId}`,
      baseCurrency: w.metadata?.baseCurrency ?? '',
    }));
}

export async function listCompanies(): Promise<Organization[]> {
  return mapWorkspaces(await request<RawWorkspace[]>('GET', '/api/workspaces'));
}
