import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { AuditLogReportPage } from './AuditLogReportPage';
import { pageSummary } from './audit-log-model';

const path = (req: Request) => new URL(req.url).pathname;

const row = (id: number) => ({
  id,
  user_name: 'Robin Ash',
  user_email: 'robin@example.test',
  action: 'created',
  subject: 'SaleInvoice',
  subject_id: id,
  summary: `Invoice ${1000 + id} created`,
  metadata: { invoice_number: String(1000 + id) },
  created_at: '2026-12-10T10:00:00.000Z',
});

function engine(opts: { forbidden?: boolean } = {}) {
  return stubEngine((req) => {
    const p = path(req);
    const url = new URL(req.url);
    if (p === '/api/dashboard/boot') return { body: { abilities: [{ subject: 'all', action: 'manage' }] } };
    if (p === '/api/users') return { body: [] };
    if (opts.forbidden && p.startsWith('/api/audit-logs'))
      return { status: 403, body: { statusCode: 403, message: 'Forbidden' } };
    if (p === '/api/audit-logs/filter-options')
      return {
        body: {
          subjects: [{ key: 'SaleInvoice', label: 'Invoice' }],
          actions: [{ key: 'created', label: 'Created' }],
        },
      };
    if (p === '/api/audit-logs') {
      const page = Number(url.searchParams.get('page'));
      const rows = page === 1 ? Array.from({ length: 20 }, (_, i) => row(i + 1)) : [row(21)];
      return { body: { data: rows, pagination: { total: 21, page, page_size: 20 } } };
    }
    return undefined;
  });
}

describe('Audit log report', () => {
  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('lists events with labels from the filter options and pages through them', async () => {
    const calls = engine();
    const user = userEvent.setup();
    renderRoute(() => <AuditLogReportPage />, { routePath: '/reports/audit-log' });
    const table = await screen.findByRole('table', { name: 'Audit log' });
    expect(within(table).getByText('Invoice 1001 created')).toBeInTheDocument();
    expect(await within(table).findAllByText('Invoice created')).toHaveLength(20);
    expect(screen.getByTestId('audit-summary')).toHaveTextContent('Showing 1–20 of 21');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Invoice 1021 created')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    const pages = calls.filter((c) => c.path === '/api/audit-logs').map((c) => new URLSearchParams(c.search));
    expect(pages[0]!.get('from')).toBeTruthy();
    expect(pages.at(-1)!.get('page')).toBe('2');

    await user.click(screen.getByRole('button', { name: 'Details of Invoice 1021 created' }));
    expect(screen.getByText('Invoice number')).toBeInTheDocument();
  });

  it('filters by event type', async () => {
    const calls = engine();
    const user = userEvent.setup();
    renderRoute(() => <AuditLogReportPage />, { routePath: '/reports/audit-log' });
    await user.selectOptions(await screen.findByLabelText('Event type'), 'SaleInvoice');
    await screen.findByRole('table', { name: 'Audit log' });
    const last = calls.filter((c) => c.path === '/api/audit-logs').at(-1)!;
    expect(new URLSearchParams(last.search).get('subject')).toBe('SaleInvoice');
  });

  it('shows the role notice on 403', async () => {
    engine({ forbidden: true });
    renderRoute(() => <AuditLogReportPage />, { routePath: '/reports/audit-log' });
    expect(await screen.findByTestId('audit-forbidden')).toHaveTextContent('can’t view the audit log');
  });

  it('summarises a page', () => {
    expect(pageSummary(1, 20, 0)).toBe('No events');
    expect(pageSummary(3, 20, 45)).toBe('Showing 41–45 of 45');
  });
});
