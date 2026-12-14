import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { UNREADABLE } from '@/lib/permissions';
import { stubEngine } from '@/test/stub-engine';
import { resetAbilities } from './abilities';
import { engineSource } from './index';

describe('engine abilities', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    resetAbilities();
    setSession(null);
  });

  it('reads the role from the boot endpoint and caches it for the session', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/dashboard/boot'
        ? { body: { abilities: [{ subject: 'TaxRate', action: 'View' }], features: [] } }
        : undefined,
    );
    expect(await engineSource.abilities()).toEqual([{ subject: 'TaxRate', action: 'View' }]);
    await engineSource.abilities();
    expect(calls.length).toBe(1);
    resetAbilities();
    await engineSource.abilities();
    expect(calls.length).toBe(2);
  });

  it('fails open when the role cannot be read, and retries next time', async () => {
    const calls = stubEngine(() => ({ status: 500, body: {} }));
    expect(await engineSource.abilities()).toBe(UNREADABLE);
    await engineSource.abilities();
    expect(calls.length).toBe(2);
  });

  it('fails open when the boot response has no abilities list', async () => {
    stubEngine(() => ({ body: { features: [] } }));
    expect(await engineSource.abilities()).toBe(UNREADABLE);
  });
});
