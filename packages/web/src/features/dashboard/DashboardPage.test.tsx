import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { DashboardPage } from './DashboardPage';

const cell = (value: string) => ({ value });
const prow = (id: string, name: string, v: string) => ({ id, cells: [cell(name), cell(v)], rowTypes: [] });
const pnlBody = {
  table: {
    columns: [
      { key: 'name', label: 'Account' },
      { key: 'total', label: 'Total' },
    ],
    rows: [
      prow('INCOME', 'Income', '$0.00'),
      prow('EXPENSES', 'Expenses', '$0.00'),
      prow('NET_INCOME', 'Net Income', '$0.00'),
    ],
  },
};

function engine(opts: { denyPnl?: boolean } = {}) {
  return stubEngine((req) => {
    const p = new URL(req.url).pathname;
    if (p === '/api/dashboard/boot') return { body: { abilities: [{ subject: 'all', action: 'manage' }] } };
    if (p === '/api/auth/account')
      return { body: { id: 1, firstName: 'Jordan', lastName: 'Lee', email: 'j@example.test' } };
    if (p === '/api/reports/profit-loss-sheet')
      return opts.denyPnl ? { status: 403, body: { message: 'no' } } : { body: pnlBody };
    if (p === '/api/ob/bank-feed/accounts') return { body: { accounts: [] } };
    if (['/api/sale-invoices', '/api/payments-received', '/api/bills'].includes(p))
      return { body: { data: [], pagination: { total: 0 } } };
    if (p === '/api/ob/fx/settings' || p.includes('/fx')) return { status: 404, body: {} };
    return undefined;
  });
}

const SAMPLE = [/Alex/, /18,422/, /48,261/, /Business Checking/];

describe('Home with the real engine', () => {
  beforeEach(() => {
    resetAbilities();
    localStorage.clear();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'j@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('every shortcut opens a screen that exists, not the "not built yet" page', async () => {
    engine();
    const { container } = renderRoute(DashboardPage, { routePath: '/dashboard' });
    await screen.findByText('No expenses this month.');
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(
      expect.arrayContaining(['/invoices/new', '/expenses/new', '/receive-payment', '/pay-bills']),
    );
    expect(hrefs.filter((h) => h?.startsWith('/new/'))).toEqual([]);
  });

  it('a new company shows zeros, the user name and next steps, and no sample figures', async () => {
    engine();
    const { container } = renderRoute(DashboardPage, { routePath: '/dashboard' });
    expect(await screen.findByText(/Jordan/)).toBeInTheDocument();
    expect(await screen.findByText('No bank accounts yet.')).toBeInTheDocument();
    expect(screen.getByText('No invoices yet.')).toBeInTheDocument();
    expect(screen.getByText('No expenses this month.')).toBeInTheDocument();
    expect(screen.getAllByText('$0.00').length).toBeGreaterThan(2);
    for (const re of SAMPLE) expect(container.textContent).not.toMatch(re);
  });

  it('hides a card the role may not see', async () => {
    engine({ denyPnl: true });
    renderRoute(DashboardPage, { routePath: '/dashboard' });
    expect(await screen.findByText('No bank accounts yet.')).toBeInTheDocument();
    expect(screen.queryByText('Net profit')).toBeNull();
    expect(screen.queryByText('Sales')).toBeNull();
  });
});

describe('Home with sample data', () => {
  afterEach(() => setSession(null));
  it('still shows the sample company', async () => {
    setSession({ mode: 'demo', token: '', organizationId: 'demo', email: 'demo@example.test' });
    renderRoute(DashboardPage, { routePath: '/dashboard' });
    expect(await screen.findByText(/Alex/)).toBeInTheDocument();
    expect(await screen.findByText('Business Checking')).toBeInTheDocument();
  });
});
