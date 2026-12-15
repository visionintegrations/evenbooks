import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { createApiKey, listApiKeys, revokeApiKey } from './api-keys';

describe('API keys engine client', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('lists keys by name and masked prefix, dropping revoked ones', async () => {
    stubEngine(() => ({
      body: [
        { id: 1, name: 'Sync', token: 'bc_ab12...', created_at: '2026-12-01T10:00:00.000Z', revoked: false },
        { id: 2, name: null, token: 'bc_cd34...', created_at: null, expires_at: null, revoked: true },
      ],
    }));
    expect(await listApiKeys()).toEqual([
      { id: 1, name: 'Sync', token: 'bc_ab12...', createdAt: '2026-12-01T10:00:00.000Z', expiresAt: null },
    ]);
  });

  it('creates with a trimmed name and returns the secret', async () => {
    const calls = stubEngine(() => ({ body: { id: 7, key: 'bc_secret' } }));
    expect(await createApiKey('  Sync  ')).toEqual({ id: 7, key: 'bc_secret' });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/api-keys/generate',
      body: { name: 'Sync' },
    });
    await createApiKey('');
    expect(calls[1]?.body).toEqual({});
  });

  it('revokes by id', async () => {
    const calls = stubEngine(() => ({ body: { id: 7, revoked: true } }));
    await revokeApiKey(7);
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/api-keys/7/revoke' });
  });
});
