import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { camelize } from '@/lib/api/normalize';
import { stubEngine } from '@/test/stub-engine';
import { listCompanies, mapWorkspaces } from './companies';

const ws = (over: Record<string, unknown>) => ({
  organization_id: 'org-a',
  is_ready: true,
  is_build_running: false,
  is_deleting: false,
  is_active: true,
  role: 'owner',
  metadata: { name: 'Alder Street Bakery', base_currency: 'USD' },
  ...over,
});

describe('companies from GET /api/workspaces (G24)', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org-a', email: 'a@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('lists the ready, active companies with their names and currency', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/workspaces'
        ? {
            body: [
              ws({}),
              ws({
                organization_id: 'org-b',
                metadata: { name: 'Birch Lane Repairs', base_currency: 'CAD' },
              }),
            ],
          }
        : undefined,
    );
    expect(await listCompanies()).toEqual([
      { id: 'org-a', name: 'Alder Street Bakery', baseCurrency: 'USD' },
      { id: 'org-b', name: 'Birch Lane Repairs', baseCurrency: 'CAD' },
    ]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/workspaces']);
  });

  it('leaves out companies that are not built, being deleted or inactive', () => {
    const rows = mapWorkspaces(
      camelize([
        ws({ organization_id: 'building', is_ready: false, is_build_running: true }),
        ws({ organization_id: 'deleting', is_deleting: true }),
        ws({ organization_id: 'inactive', is_active: false }),
        ws({ organization_id: 'ok' }),
      ]),
    );
    expect(rows.map((r) => r.id)).toEqual(['ok']);
  });

  it('falls back to a plain label when a company has no name yet', () => {
    expect(mapWorkspaces(camelize([ws({ metadata: undefined })]))).toEqual([
      { id: 'org-a', name: 'Company org-a', baseCurrency: '' },
    ]);
  });
});
