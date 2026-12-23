import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { SystemPage } from './SystemPage';
import { backupLabel } from './system-logic';

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

const company = (id: number, name: string | null, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  created_at: '2026-11-01T10:00:00Z',
  member_count: id,
  last_sign_in_at: null,
  state: 'active',
  ...extra,
});

function engine(opts: {
  companies?: unknown;
  status?: unknown;
  companiesStatus?: number;
  statusStatus?: number;
}) {
  return stubEngine((req) => {
    const p = new URL(req.url).pathname;
    if (p === '/api/ob/system/companies')
      return { status: opts.companiesStatus ?? 200, body: opts.companies ?? { companies: [] } };
    if (p === '/api/ob/system/status')
      return {
        status: opts.statusStatus ?? 200,
        body: opts.status ?? {
          version: '1.2.3',
          migrations: { state: 'up_to_date', applied_count: 10, pending_count: 0 },
          last_backup: { result: 'success', finished_at: hoursAgo(2), size_bytes: 2048 },
        },
      };
    if (p === '/api/ob/system/people') return { body: { people: [] } };
    return undefined;
  });
}

const backup = (result: string, finished_at: string | null, size_bytes: number | null = 1024) => ({
  version: '1.2.3',
  migrations: { state: 'pending', applied_count: 10, pending_count: 2 },
  last_backup: { result, finished_at, size_bytes },
});

describe('System page', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'op@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('shows status and companies, with unknown values said plainly', async () => {
    engine({
      companies: { companies: [company(1, 'Birch Cafe'), company(2, null, { created_at: null })] },
    });
    renderRoute(SystemPage, { routePath: '/system' });
    const table = await screen.findByRole('table', { name: 'Companies' });
    expect(within(table).getByText('Birch Cafe')).toBeInTheDocument();
    expect(within(table).getAllByText('Unknown').length).toBe(2);
    expect(within(table).getAllByText('Never').length).toBe(2);
    expect(screen.getByText('1.2.3')).toBeInTheDocument();
    expect(screen.getByText('Up to date')).toBeInTheDocument();
    expect(screen.getByText('Succeeded')).toBeInTheDocument();
  });

  it('marks a backup older than 48 hours out of date even when it succeeded', async () => {
    engine({ status: backup('success', hoursAgo(49)) });
    renderRoute(SystemPage, { routePath: '/system' });
    expect(await screen.findByText('Out of date')).toBeInTheDocument();
    expect(screen.getByText(/Updates waiting \(2 waiting\)/)).toBeInTheDocument();
    expect(screen.queryByText('Succeeded')).toBeNull();
  });

  it('labels failed and unknown backups', async () => {
    engine({ status: backup('failed', hoursAgo(1), null) });
    renderRoute(SystemPage, { routePath: '/system' });
    expect(await screen.findByText('Failed')).toBeInTheDocument();
    expect(backupLabel({ result: 'unknown', finishedAt: null, sizeBytes: null })).toBe('Unknown');
    expect(backupLabel({ result: 'success', finishedAt: hoursAgo(47), sizeBytes: 1 })).toBe('Succeeded');
  });

  it('shows the ordinary not-found screen on a 404 and nothing about this page', async () => {
    engine({ companiesStatus: 404, statusStatus: 404, companies: { message: 'Not Found' }, status: {} });
    renderRoute(SystemPage, { routePath: '/system' });
    expect(await screen.findByText(/isn’t built yet/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('System status')).toBeNull();
  });

  it('shows nothing page-specific before access is settled, then not-found on a 404', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    stubEngine(async () => {
      await gate;
      return { status: 404, body: { message: 'Not Found' } };
    });
    renderRoute(SystemPage, { routePath: '/system' });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByText(/Loading/)).toBeNull();
    release();
    expect(await screen.findByText(/isn’t built yet/)).toBeInTheDocument();
    expect(screen.queryByText('System status')).toBeNull();
  });

  it('shows an error with retry for a non-404 failure', async () => {
    engine({ companiesStatus: 500, companies: { message: 'boom' } });
    renderRoute(SystemPage, { routePath: '/system' });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('says so when there are no companies', async () => {
    engine({});
    renderRoute(SystemPage, { routePath: '/system' });
    expect(await screen.findByText('No companies yet.')).toBeInTheDocument();
  });

  it('searches, sorts and pages', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 30 }, (_, i) => company(i + 1, `Co ${String(i + 1).padStart(2, '0')}`));
    engine({ companies: { companies: many } });
    renderRoute(SystemPage, { routePath: '/system' });
    const table = await screen.findByRole('table', { name: 'Companies' });
    expect(within(table).getAllByRole('row')).toHaveLength(26);
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(within(table).getAllByRole('row')).toHaveLength(6);
    await user.click(within(table).getByRole('button', { name: 'People' }));
    await user.click(within(table).getByRole('button', { name: 'People' }));
    expect(screen.getByRole('columnheader', { name: 'People' })).toHaveAttribute('aria-sort', 'descending');
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Co 30');
    await user.type(screen.getByLabelText('Search companies'), 'co 07');
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    await user.clear(screen.getByLabelText('Search companies'));
    await user.type(screen.getByLabelText('Search companies'), 'zzz');
    expect(screen.getByText('No companies match that search.')).toBeInTheDocument();
  });
});
