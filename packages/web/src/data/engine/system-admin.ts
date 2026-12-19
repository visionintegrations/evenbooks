/** System admin (slice 1): the operator's read-only view. Own endpoints under `/api/ob/system`. */
import { request } from './http';

export type SystemCompanyState = 'active' | 'inactive' | 'deleting' | 'building' | 'not_set_up';

export interface SystemCompany {
  id: number;
  name: string | null;
  createdAt: string | null;
  memberCount: number;
  lastSignInAt: string | null;
  state: SystemCompanyState;
}

export interface SystemStatus {
  version: string;
  migrations: {
    state: 'up_to_date' | 'pending' | 'unknown';
    appliedCount: number | null;
    pendingCount: number | null;
  };
  lastBackup: {
    result: 'success' | 'failed' | 'unknown';
    finishedAt: string | null;
    sizeBytes: number | null;
  };
}

export async function listSystemCompanies(): Promise<SystemCompany[]> {
  const raw = await request<{ companies?: SystemCompany[] }>('GET', '/api/ob/system/companies');
  return raw?.companies ?? [];
}

export function getSystemStatus(): Promise<SystemStatus> {
  return request<SystemStatus>('GET', '/api/ob/system/status');
}
