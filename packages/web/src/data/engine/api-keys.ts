/**
 * API keys (P10a, ADR-0003 G32): the engine's `Auth/AuthApiKeys.controllers.ts`, administrators only
 * (`manage all`). The full key is returned once, by `generate`; the list only has a masked prefix.
 */
import { request } from './http';

export interface ApiKey {
  id: number;
  name: string;
  /** Masked prefix, e.g. `bc_1a2b...`. */
  token: string;
  createdAt: string | null;
  expiresAt: string | null;
}

interface RawApiKey {
  id: number;
  name?: string | null;
  token?: string | null;
  createdAt?: string | null;
  expiresAt?: string | null;
  revoked?: boolean;
}

export async function listApiKeys(): Promise<ApiKey[]> {
  const raw = await request<RawApiKey[] | { data?: RawApiKey[] }>('GET', '/api/api-keys');
  const rows = Array.isArray(raw) ? raw : (raw?.data ?? []);
  return rows
    .filter((r) => !r.revoked)
    .map((r) => ({
      id: r.id,
      name: r.name ?? '',
      token: r.token ?? '',
      createdAt: r.createdAt ?? null,
      expiresAt: r.expiresAt ?? null,
    }));
}

/** Creates a key and returns the full secret: the only time it can be read. */
export async function createApiKey(name: string): Promise<{ id: number; key: string }> {
  const trimmed = name.trim();
  return request<{ id: number; key: string }>('POST', '/api/api-keys/generate', {
    body: trimmed ? { name: trimmed } : {},
  });
}

export async function revokeApiKey(id: number): Promise<void> {
  await request('PUT', '/api/api-keys/{id}/revoke', { path: { id } });
}
