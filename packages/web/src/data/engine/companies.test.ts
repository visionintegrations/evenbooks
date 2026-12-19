import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { camelize } from '@/lib/api/normalize';
import { stubEngine } from '@/test/stub-engine';
import { pollBuild } from '@/features/onboarding/setup-logic';
import { buildOrganization } from './onboarding';
import {
  createCompany,
  listCompanies,
  mapWorkspaces,
  workspaceBuildStatus,
  workspaceStatusReader,
  workspaceToStatus,
} from './companies';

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
        ws({ organization_id: 'suspended', is_suspended: true }),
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

const input = {
  name: '  Cedar Hollow Studio ',
  industry: '',
  country: 'CA',
  baseCurrency: 'CAD',
  fiscalYearStart: 'april' as const,
  timezone: 'America/Toronto',
};

const job = (over: Record<string, unknown>) => ({
  id: '77',
  progress: 0,
  is_completed: false,
  is_running: false,
  is_waiting: false,
  is_failed: false,
  ...over,
});

describe('add a company (design/m8-create-company.md)', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org-a', email: 'a@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('createCompany posts the setup body to /api/workspaces and reads the ids', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/workspaces' && req.method === 'POST'
        ? { body: { organization_id: 'org-new', job_id: 77 } }
        : undefined,
    );
    expect(await createCompany(input)).toEqual({ organizationId: 'org-new', jobId: '77' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({
      name: 'Cedar Hollow Studio',
      location: 'CA',
      baseCurrency: 'CAD',
      timezone: 'America/Toronto',
      fiscalYear: 'april',
      language: 'en',
    });
  });

  it('sends the same body as first-time setup', async () => {
    const calls = stubEngine((req) => {
      const p = new URL(req.url).pathname;
      if (p === '/api/workspaces') return { body: { organization_id: 'org-new', job_id: 1 } };
      if (p === '/api/organization/build') return { body: { data: { job_id: 2 } } };
      return undefined;
    });
    await createCompany(input);
    await buildOrganization(input);
    expect(calls[0]!.body).toEqual(calls[1]!.body);
  });

  it('workspaceBuildStatus reads /api/workspaces/build/{id}', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/workspaces/build/77'
        ? { body: job({ is_running: true, progress: 40 }) }
        : undefined,
    );
    expect(await workspaceBuildStatus('77')).toEqual({ id: '77', state: 'running', progress: 40 });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/workspaces/build/77']);
  });

  it('maps a workspace row (or a missing one) to an organization status', () => {
    const [row] = camelize<Record<string, unknown>[]>([
      ws({ organization_id: 'org-new', is_ready: false, is_build_running: true, build_job_id: 77 }),
    ]);
    expect(workspaceToStatus('org-new', row as never)).toEqual({
      organizationId: 'org-new',
      name: 'Alder Street Bakery',
      isReady: false,
      isBuildRunning: true,
      buildJobId: '77',
    });
    expect(workspaceToStatus('org-x', undefined)).toEqual({
      organizationId: 'org-x',
      name: '',
      isReady: false,
      isBuildRunning: false,
      buildJobId: null,
    });
  });

  describe('pollBuild with the workspace reader', () => {
    const fast = { sleep: async () => undefined, intervalMs: 0 };
    const take = <T>(q: T[]) => (q.length > 1 ? q.shift()! : q[0]!);

    function engine(rows: unknown[][], jobs: { status?: number; body: unknown }[]) {
      return stubEngine((req) => {
        const p = new URL(req.url).pathname;
        if (p === '/api/workspaces') return { body: take(rows) };
        if (p.startsWith('/api/workspaces/build/')) return take(jobs);
        return undefined;
      });
    }

    it('is ready once the job completes and the row says ready', async () => {
      engine(
        [[ws({ organization_id: 'org-new', is_ready: true })]],
        [{ body: job({ is_waiting: true }) }, { body: job({ is_completed: true }) }],
      );
      const result = await pollBuild('77', {
        jobStatus: workspaceBuildStatus,
        currentOrganization: workspaceStatusReader('org-new'),
        ...fast,
      });
      expect(result).toBe('ready');
    });

    it('reports a failed job', async () => {
      engine([[]], [{ body: job({ is_failed: true }) }]);
      const result = await pollBuild('77', {
        jobStatus: workspaceBuildStatus,
        currentOrganization: workspaceStatusReader('org-new'),
        ...fast,
      });
      expect(result).toBe('failed');
    });

    it('falls back to the workspace row when the job answers 404', async () => {
      engine(
        [
          [ws({ organization_id: 'org-new', is_ready: false })],
          [ws({ organization_id: 'org-a' }), ws({ organization_id: 'org-new', is_ready: true })],
        ],
        [{ status: 404, body: { errors: [{ type: 'JOB_NOT_FOUND' }] } }],
      );
      const result = await pollBuild('77', {
        jobStatus: workspaceBuildStatus,
        currentOrganization: workspaceStatusReader('org-new'),
        ...fast,
      });
      expect(result).toBe('ready');
    });
  });
});
