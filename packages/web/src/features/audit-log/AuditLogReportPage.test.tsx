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

function engine(opts: { forbidden?: boolean; rows?: object[]; total?: number } = {}) {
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
    if (p === '/api/audit-logs' && opts.rows)
      return {
        body: {
          data: opts.rows,
          pagination: { total: opts.total ?? opts.rows.length, page: 1, page_size: 20 },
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
    expect(await within(table.querySelector('tbody')!).findAllByText('Invoice created')).toHaveLength(20);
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

  it('keeps a change and a sign-in with the same id apart, and shows the address', async () => {
    const error = vi.spyOn(console, 'error');
    engine({
      rows: [
        { ...row(7), source: 'books', user_id: 3, ip: '203.0.113.7' },
        {
          ...row(7),
          source: 'security',
          user_id: 4,
          user_name: null,
          user_email: null,
          subject: 'SignIn',
          action: 'succeeded',
          summary: '',
          metadata: { method: 'password' },
          ip: null,
        },
      ],
    });
    const user = userEvent.setup();
    renderRoute(() => <AuditLogReportPage />, { routePath: '/reports/audit-log' });
    const table = await screen.findByRole('table', { name: 'Audit log' });
    expect(within(table).getByRole('columnheader', { name: 'IP address' })).toBeInTheDocument();
    expect(within(table).getByText('203.0.113.7')).toBeInTheDocument();
    expect(within(table).getByText('Former or removed user')).toBeInTheDocument();

    await user.click(within(table).getByRole('button', { name: 'Details of SignIn' }));
    expect(within(table).getByText('Method')).toBeInTheDocument();
    expect(within(table).queryByText('Invoice number')).not.toBeInTheDocument();
    expect(error.mock.calls.flat().join(' ')).not.toContain('same key');
    error.mockRestore();
  });

  it('says when older events need narrower dates', async () => {
    engine({ rows: [row(1)], total: 12_000 });
    renderRoute(() => <AuditLogReportPage />, { routePath: '/reports/audit-log' });
    expect(await screen.findByTestId('audit-depth')).toHaveTextContent('newest 10,000 events');
  });

  it('filters the columns of the loaded page only, and says so', async () => {
    engine();
    const user = userEvent.setup();
    renderRoute(() => <AuditLogReportPage />, { routePath: '/reports/audit-log' });
    const table = await screen.findByRole('table', { name: 'Audit log' });
    expect(screen.getByTestId('audit-page-only')).toHaveTextContent('only the events on this page');
    await user.type(within(table).getByLabelText('Filter Name'), '1003');
    expect(within(table).getByText('Invoice 1003 created')).toBeInTheDocument();
    expect(within(table).queryByText('Invoice 1001 created')).toBeNull();
    expect(screen.getByText('1 of 20 rows match')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).toBeNull();
    await user.click(within(table).getByRole('button', { name: 'Name' }));
    expect(within(table).getByRole('columnheader', { name: 'Name' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
  });

  it('summarises a page', () => {
    expect(pageSummary(1, 20, 0)).toBe('No events');
    expect(pageSummary(3, 20, 45)).toBe('Showing 41–45 of 45');
  });
});
